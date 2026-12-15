// Only the native dev launcher defines this display hint. The Go host enforces storage policy.
const store = import.meta.env.KIPIVO_DEV_STORE;
export const sqliteDev = store === "sqlite";
export const desktopDev = sqliteDev || store === "system";
export const devCredentialHint =
  "请检查开发目录 dev/vault 下的 SQLite 凭据库、密钥文件和访问权限。";
