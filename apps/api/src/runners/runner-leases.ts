import type { RedisClient } from "bun";

export const runnerOnlineKey = (runnerId: string) => `runner:online:${runnerId}`;
export const runnerLeaseMs = 45_000;
export const runnerLeaseDeadlinesKey = (database: string) =>
  `kipivo:runner:lease-deadlines:${database}`;
export const maintenanceLeaseKey = (database: string) => `kipivo:runner:maintenance:${database}`;

const redisNow = `local time = redis.call('TIME')
local now = time[1] * 1000 + math.floor(time[2] / 1000)`;
const changeOwner = `${redisNow}
local operation, runner, owner, ttl = unpack(ARGV)
if operation == 'connect' then
  redis.call('SET', KEYS[1], owner, 'PX', ttl)
elseif redis.call('GET', KEYS[1]) ~= owner then
  return 0
elseif operation == 'disconnect' then
  return redis.call('DEL', KEYS[1])
else
  redis.call('PEXPIRE', KEYS[1], ttl)
end
redis.call('ZADD', KEYS[2], now + tonumber(ttl), runner)
return 1`;

// Leave the deadline indexed until the disconnect transaction commits. If a newer owner
// arrived in the meantime, its deadline must survive the old owner's maintenance pass.
const reconcileDeadline = `${redisNow}
local score = redis.call('ZSCORE', KEYS[2], ARGV[1])
if not score or tonumber(score) > now then return end
local ttl = redis.call('PTTL', KEYS[1])
if ttl > 0 then
  redis.call('ZADD', KEYS[2], now + ttl, ARGV[1])
elseif ttl == -2 then
  redis.call('ZREM', KEYS[2], ARGV[1])
end`;

const keepMaintenanceLease = `if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
if ARGV[2] == '0' then return redis.call('DEL', KEYS[1]) end
return redis.call('PEXPIRE', KEYS[1], ARGV[2])`;

export class RunnerLeases {
  private readonly deadlines: string;
  private readonly maintenance: string;

  constructor(
    private readonly redis: RedisClient,
    database: string,
  ) {
    this.deadlines = runnerLeaseDeadlinesKey(database);
    this.maintenance = maintenanceLeaseKey(database);
  }

  change(operation: "connect" | "heartbeat" | "disconnect", runnerId: string, owner: string) {
    return this.redis.send("EVAL", [
      changeOwner,
      "2",
      runnerOnlineKey(runnerId),
      this.deadlines,
      operation,
      runnerId,
      owner,
      String(runnerLeaseMs),
    ]);
  }

  owner(runnerId: string) {
    return this.redis.get(runnerOnlineKey(runnerId));
  }

  async needsBootstrap() {
    return (await this.redis.send("ZSCORE", [this.deadlines, "initialized"])) === null;
  }

  async bootstrap(runnerIds: string[]) {
    // A sentinel distinguishes an empty index from an old deployment or Redis data loss.
    await this.redis.send("ZADD", [
      this.deadlines,
      "NX",
      "+inf",
      "initialized",
      ...runnerIds.flatMap((id) => ["0", id]),
    ]);
  }

  async due(): Promise<string[]> {
    return this.redis.send("EVAL", [
      `${redisNow}\nreturn redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', now)`,
      "1",
      this.deadlines,
    ]);
  }

  async reconcile(runnerId: string) {
    await this.redis.send("EVAL", [
      reconcileDeadline,
      "2",
      runnerOnlineKey(runnerId),
      this.deadlines,
      runnerId,
    ]);
  }

  async takeMaintenance(owner: string, cadenceMs: number) {
    return (
      (await this.redis.send("SET", [
        this.maintenance,
        owner,
        "NX",
        "PX",
        String(Math.max(60_000, cadenceMs)),
      ])) === "OK"
    );
  }

  async finishMaintenance(owner: string, remainingMs: number) {
    await this.redis.send("EVAL", [
      keepMaintenanceLease,
      "1",
      this.maintenance,
      owner,
      String(Math.max(0, remainingMs)),
    ]);
  }
}
