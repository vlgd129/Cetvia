export async function run(args, ctx) {
  if (ctx.action === 'read') return ctx.call('fs:read', { name: 'notes.txt' })
  return ctx.call('fs:write', { name: 'notes.txt', text: args.text })
}
