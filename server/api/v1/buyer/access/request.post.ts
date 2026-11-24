export default defineEventHandler(event => runBuyerAccess(event, async () => {
  assertBuyerOrigin(event)
  const body = await readBody<{ email?: unknown }>(event)
  return requestBuyerCode(event, body?.email)
}))
