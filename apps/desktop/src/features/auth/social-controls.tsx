import { useEffect, useState } from "react";
import { toast } from "@kipivo/ui/toast";
import { Account, type LoginMethods } from "../../mygo.gen";
import googleIcon from "../../../../../assets/brand/oauth/google.png";
import githubIcon from "../../../../../assets/brand/oauth/github.svg";
import {
  getLoginMethods,
  names,
  socialError,
  startWebOAuth,
  unlinkLoginMethod,
  type Provider,
} from "./social";

function ProviderMark({ provider }: { provider: Provider }) {
  return (
    <img
      src={provider === "google" ? googleIcon : githubIcon}
      alt=""
      width={18}
      height={18}
      className={provider === "github" ? "size-[18px] dark:invert" : "size-[18px] object-contain"}
    />
  );
}

function Pending({ provider, native }: { provider: Provider; native: boolean }) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-xl bg-hover px-3 py-2.5 text-xs">
      <output className="flex items-center gap-2">
        <ProviderMark provider={provider} />
        {native ? "等待浏览器授权…" : "正在跳转…"}
      </output>
      {native && (
        <button
          type="button"
          className="font-medium text-accent"
          onClick={() => void Account.cancelSocialLogin()}
        >
          取消授权
        </button>
      )}
    </div>
  );
}

export function SocialButtons({
  providers,
  pending,
  native,
  disabled,
  start,
}: {
  providers: Provider[];
  pending: Provider | null;
  native: boolean;
  disabled: boolean;
  start: (provider: Provider) => void;
}) {
  if (!providers.length) return null;
  return (
    <div className="mb-3 space-y-2">
      {pending ? (
        <Pending provider={pending} native={native} />
      ) : (
        providers.map((provider) => (
          <button
            type="button"
            key={provider}
            disabled={disabled}
            onClick={() => start(provider)}
            className="flex h-10 w-full items-center justify-center gap-2.5 rounded-xl border border-line bg-surface text-sm font-medium text-ink transition-colors hover:bg-hover disabled:opacity-50"
          >
            <ProviderMark provider={provider} />
            使用 {names[provider]} 登录
          </button>
        ))
      )}
      <div className="flex items-center gap-3 pt-1 text-xs text-secondary before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">
        或使用邮箱
      </div>
    </div>
  );
}

export function LoginMethodsPanel({
  providers,
  native,
  owner,
}: {
  providers: Provider[];
  native: boolean;
  owner: string;
}) {
  const [data, setData] = useState<LoginMethods>();
  const [pending, setPending] = useState<Provider | null>(null);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  function refresh() {
    setData(undefined);
    setError("");
    setRevision((n) => n + 1);
  }

  useEffect(() => {
    let active = true;
    void getLoginMethods(native, owner).then(
      (next) => {
        if (active) setData(next);
      },
      () => {
        if (active) setError("暂时无法获取登录方式。");
      },
    );
    return () => {
      active = false;
    };
  }, [native, owner, revision]);

  useEffect(() => {
    if (native) return () => void Account.cancelSocialLogin();
  }, [native, owner]);

  async function change(provider: Provider, id?: string) {
    if (pending || removing || !data) return;
    if (id && !window.confirm("解除 " + names[provider] + " 登录绑定？")) return;
    setError("");
    try {
      if (id) {
        setRemoving(true);
        await unlinkLoginMethod(native, owner, id);
      } else {
        setPending(provider);
        if (!native) {
          await startWebOAuth(provider, true);
          return;
        }
        await Account.socialLogin(provider, owner);
      }
      refresh();
      toast.success(id ? "已解除绑定" : "已绑定 " + names[provider]);
    } catch (reason) {
      if (id) setData(undefined);
      setError(socialError(reason, id ? "未能确认解绑结果，请刷新登录方式。" : undefined));
    } finally {
      setPending(null);
      setRemoving(false);
    }
  }
  const remaining =
    (data?.password ? 1 : 0) +
    (data?.accounts.filter((a) => providers.some((p) => p === a.provider)).length ?? 0);
  return (
    <section aria-label="登录方式" className="space-y-2.5 px-4 py-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-ink">第三方登录方式</span>
        {data && (
          <span className="text-[11px] text-secondary">
            邮箱密码 · {data.password ? "已设置" : "未设置"}
          </span>
        )}
      </div>
      {data ? (
        <div className="space-y-2">
          {providers.map((provider) => {
            const items = data.accounts.filter((item) => item.provider === provider);
            const current = items.length ? items : [undefined];
            return current.map((item, index) => (
              <div
                key={item?.id ?? provider}
                className="flex items-center justify-between gap-3 rounded-lg bg-canvas px-3 py-2"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <ProviderMark provider={provider} />
                  <span className="truncate font-medium text-ink">
                    {names[provider]}
                    {items.length > 1 ? " " + (index + 1) : ""}
                  </span>
                </div>
                {item && remaining <= 1 ? (
                  <span className="text-[11px] text-secondary">唯一登录方式</span>
                ) : (
                  <button
                    type="button"
                    disabled={!!pending || removing}
                    aria-label={(item ? "解绑 " : "绑定 ") + names[provider]}
                    className="shrink-0 rounded-lg border border-line bg-surface px-3 py-1 text-xs font-medium text-ink hover:bg-hover disabled:opacity-50"
                    onClick={() => void change(provider, item?.id)}
                  >
                    {item ? "解绑" : "绑定"}
                  </button>
                )}
              </div>
            ));
          })}
          {pending && <Pending native={native} provider={pending} />}
        </div>
      ) : (
        !error && <output className="text-[11px] text-secondary">正在检查登录方式…</output>
      )}
      {error && (
        <p className="text-accent" role="alert">
          {error}{" "}
          {!data && (
            <button type="button" className="underline" onClick={refresh}>
              刷新登录方式
            </button>
          )}
        </p>
      )}
    </section>
  );
}
