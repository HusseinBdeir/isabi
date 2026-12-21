// Pending approval. No request, account, or environment setting enables this.
export function askConnectionStatus() {
  return Object.freeze({ state: 'unavailable', visible: false, payer: null });
}
