export default defineEventHandler(event => runBuyerAccess(event, async () => {
  assertBuyerOrigin(event)
  const body = await readBody<{ token?: unknown }>(event)
  return createExchange(event, body?.token)
}))
