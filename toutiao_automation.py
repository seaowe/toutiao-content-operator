import asyncio
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as p:
        browser = await p.chromium.connect_over_cdp('http://127.0.0.1:9222')
        print('Connected. Contexts:', len(browser.contexts))
        for i, ctx in enumerate(browser.contexts):
            print(f'  Context {i}: {len(ctx.pages)} pages')
            for j, page in enumerate(ctx.pages):
                print(f'    Page {j}: {page.url[:80]}')

        ctx = browser.contexts[0]
        # Use page that is not the sync dialog
        target_page = None
        for pg in ctx.pages:
            if 'sync' not in pg.url:
                target_page = pg
                break
        if not target_page:
            target_page = await ctx.new_page()

        print('\n--- Navigating to Toutiao ---')
        await target_page.goto('https://www.toutiao.com/', wait_until='domcontentloaded', timeout=30000)
        print('URL:', target_page.url[:80])

        # Wait for content
        await target_page.wait_for_timeout(5000)

        # Check for login page indicators
        login_elements = await target_page.query_selector_all('[class*="login"], [id*="login"]')
        print('Login-related elements:', len(login_elements))
        for el in login_elements[:5]:
            t = await el.inner_text()
            print('  ', t[:60])

        # Check page title and main content
        title = await target_page.title()
        print('Page title:', title)

        # Check body text length
        body_text = await target_page.inner_text('body')
        print('Body text length:', len(body_text))
        print('Body preview:', body_text[:200])

        # Check for Toutiao-specific elements
        for sel in ['.feed-card-article', '.tab-bar-active', '[class*="tab-bar"]', 'h1, h2, h3']:
            els = await target_page.query_selector_all(sel)
            if els:
                print(f'Selector "{sel}" found: {len(els)} elements')

        # Check cookies
        cookies = await ctx.cookies()
        toutiao_cookies = [c for c in cookies if 'toutiao' in c['domain'].lower()]
        print('\nToutiao cookies:', len(toutiao_cookies))
        for c in toutiao_cookies[:10]:
            print(f'  {c["name"]} = {c["value"][:30]}...')

        # Screenshot
        await target_page.screenshot(path=r'C:\Users\Administrator\WorkBuddy\Claw\toutiao_page.png')
        print('\nScreenshot saved')

        await browser.close()

asyncio.run(main())
