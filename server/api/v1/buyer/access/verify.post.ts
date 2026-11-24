export default defineEventHandler(event => runBuyerAccess(event, async () => {
  assertBuyerOrigin(event)
  const body = await readBody<{ challenge_id?: unknown, code?: unknown }>(event)
  return verifyBuyerCode(event, body?.challenge_id, body?.code)
}))
