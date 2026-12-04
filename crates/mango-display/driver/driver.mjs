import { chromium } from "patchright-core"
const [endpoint, url] = process.argv.slice(2)
const focused = (page) =>
  Promise.race([page.evaluate(() => document.hasFocus()), new Promise((resolve) => setTimeout(resolve, 2000, false))]).catch(
    () => false,
  )
let page
try {
  const context = (await chromium.connectOverCDP(endpoint, { timeout: 10000 })).contexts()[0]
  const pages = context.pages()
  const states = await Promise.all(pages.map(focused))
  page = pages.find((_, index) => states[index]) ?? pages.at(-1) ?? (await context.newPage())
  await page.bringToFront()
} catch (error) {
  process.stderr.write(error.message.split("\n")[0])
  process.exit(2)
}
try {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 40000 })
} catch (error) {
  process.stderr.write(error.message.split("\n")[0])
  process.exitCode = 1
}
process.exit()
