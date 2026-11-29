export async function dependenciesReady(
  postgres: () => Promise<unknown>,
  redis: () => Promise<unknown>,
  timeoutMs = 2_000,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.all([Promise.resolve().then(postgres), Promise.resolve().then(redis)]).then(
        () => true,
        () => false,
      ),
      new Promise<false>((resolve) => {
        timer = setTimeout(resolve, timeoutMs, false);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
