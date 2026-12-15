export const MAX_INBOUND_FILE_BYTES = 20 * 1024 * 1024
/** One message's attachments share a budget, so four files cannot all arrive at the per-file maximum. */
export const MAX_INBOUND_TOTAL_BYTES = 2 * MAX_INBOUND_FILE_BYTES
