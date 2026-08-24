"""
今日头条自动点赞+评论脚本 v11
CDP连接已登录的Edge，自动化点赞评论。
"""
import asyncio
import random
from playwright.async_api import async_playwright

CDP_URL = 'http://127.0.0.1:9222'
COMMENT_TEXTS = [
    "涨知识了", "有道理", "说得对", "学到了", "不错",
    "支持分享", "内容很干", "感谢分享", "观点新颖", "说得不错"
]

def rdelay(min_s=0.5, max_s=2.0):
    return min_s + random.random() * (max_s - min_s)

async def do_like(page):
    try:
        btn = await page.query_selector('button[aria-label*="点赞"]')
        if btn:
            await btn.click()
            await asyncio.sleep(rdelay(0.3, 0.8))
            print('  [like] OK')
            return True
        btns = await page.query_selector_all('[class*="like"]')
        for b in btns:
            txt = await b.inner_text()
            if '赞' in txt:
                await b.click()
                await asyncio.sleep(rdelay(0.3, 0.8))
                print(f'  [like] OK: {txt}')
                return True
        print('  [like] not found')
        return False
    except Exception as e:
        print(f'  [like] err: {e}')
        return False

async def do_comment(page):
    try:
        btn = await page.query_selector('[class*="comment"]')
        if not btn:
            for b in await page.query_selector_all('button'):
                txt = await b.inner_text()
                if '评' in txt:
                    btn = b
                    break
        if not btn:
            print('  [comment] no button')
            return False
        await btn.click()
        await asyncio.sleep(rdelay(1.0, 2.0))
        print('  [comment] opened')

        inp = await page.query_selector('textarea[class*="comment"], [class*="comment-input"], [placeholder*="评论"]')
        if not inp:
            await asyncio.sleep(1)
            inp = await page.query_selector('textarea, input[type="text"]')
        if inp:
            await inp.click()
            await asyncio.sleep(0.3)
            text = random.choice(COMMENT_TEXTS)
            await inp.fill(text)
            await asyncio.sleep(0.5)
            sub = await page.query_selector('button[class*="submit"], button[class*="send"]')
            if sub:
                await sub.click()
            else:
                await inp.press('Enter')
            await asyncio.sleep(rdelay(0.5, 1.0))
            print(f'  [comment] OK: "{text}"')
            return True
        print('  [comment] no input')
        return False
    except Exception as e:
        print(f'  [comment] err: {e}')
        return False

async def main():
    async with async_playwright() as p:
        browser = await p.chromium.connect_over_cdp(CDP_URL)
        print(f'Connected! Contexts: {len(browser.contexts)}')

        ctx = browser.contexts[0]
        page = None
        for pg in ctx.pages:
            if 'toutiao' in pg.url.lower():
                page = pg
                break
        if not page:
            page = await ctx.new_page()
            await page.goto('https://www.toutiao.com/', wait_until='domcontentloaded', timeout=30000)

        body = await page.inner_text('body')
        print(f'Logged in: {"消息" in body and "发布作品" in body and "登录" not in body}')
        print(f'Article cards: {len(await page.query_selector_all(".feed-card-article"))}')

        total_success = 0
        total_attempts = 0
        cycle = 0
        MAX = 5

        while cycle < MAX:
            cycle += 1
            print(f'\n=== Article {cycle}/{MAX} ===')

            cards = await page.query_selector_all('.feed-card-article')
            print(f'Cards: {len(cards)}')

            target = None
            for card in cards:
                try:
                    if await card.is_visible():
                        txt = (await card.inner_text())[:60]
                        print(f'  Card: {txt}')
                        link = await card.query_selector('a[href*="/article"]')
                        if link:
                            await link.click()
                            target = card
                            break
                except:
                    pass

            if not target:
                print('No cards, scrolling...')
                await page.evaluate('window.scrollBy(0, 800)')
                await page.wait_for_timeout(3000)
                continue

            await asyncio.sleep(rdelay(2.0, 3.5))
            print(f'  URL: {page.url[:80]}')

            # Like
            total_attempts += 1
            liked = await do_like(page)
            if liked:
                total_success += 1

            await asyncio.sleep(rdelay(1.0, 2.0))

            # Comment
            commented = await do_comment(page)
            if commented:
                total_success += 1

            await asyncio.sleep(rdelay(1.0, 2.0))

            # Go back to homepage (close article by navigating back)
            try:
                await page.goto('https://www.toutiao.com/', wait_until='domcontentloaded', timeout=15000)
                print('  [close] navigated back')
            except:
                pass

            # Scroll to next
            await page.wait_for_timeout(2000)

        print(f'\n=== DONE ===')
        print(f'Processed: {cycle-1} articles')
        print(f'Success: {total_success}/{total_attempts}')
        await page.screenshot(path=r'C:\Users\Administrator\WorkBuddy\Claw\toutiao_done.png')
        print('Screenshot saved')
        await browser.close()

asyncio.run(main())
