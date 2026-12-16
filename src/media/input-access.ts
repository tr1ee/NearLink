import type { WindowsInputAccess } from "../shared/protocol";

export function inputAccessWarning(access?: WindowsInputAccess) {
  return access?.backend === "direct" && access.state === "higher-integrity"
    ? "Windows 前台程序的权限高于 NearLink，键鼠可能无法生效。请在 Windows 本机的 NearLink 托盘菜单选择“修复管理员／游戏输入…”，完成本机授权后重新连接。"
    : "";
}
