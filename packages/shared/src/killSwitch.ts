// Message the owner wallet signs to change the emergency stop. Shared by the browser and server.
export function killSwitchMessage(active: boolean, reason: string, issuedAt: number): string {
  return [
    "Tradynt emergency stop",
    `Action: ${active ? "STOP all trading" : "RESUME trading"}`,
    `Reason: ${reason.trim() || "-"}`,
    `Issued at: ${issuedAt}`,
  ].join("\n");
}
