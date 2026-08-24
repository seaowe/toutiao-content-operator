import asyncio
import json
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as p:
        browser = await p.chromium.connect_over_cdp('http://127.0.0.1:9222')
        ctx = browser.contexts[0]
        page = ctx.pages[0] if ctx.pages else await ctx.new_page()

        # Check CDP raw cookies via HTTP API
        import urllib.request
        try:
            resp = urllib.request.urlopen('http://127.0.0.1:9222/json', timeout=5)
            pages = json.loads(resp.read().decode())
            for pg in pages:
                print(f"CDP Page: {pg.get('type','?')} | {pg.get('url','')[:80]}")
                if pg.get('type') == 'page':
                    ws_url = pg.get('webSocketDebuggerUrl', '')
                    print(f"  WebSocket: {ws_url[:80]}")
        except Exception as e:
            print(f'CDP HTTP error: {e}')

        # Check cookies from Playwright perspective
        cookies = await ctx.cookies()
        print(f'\nPlaywright cookies: {len(cookies)}')
        tt = [c for c in cookies if 'toutiao' in c['domain'].lower()]
        print(f'Toutiao cookies (Playwright): {len(tt)}')
        for c in tt[:5]:
            print(f'  domain={c["domain"]} name={c["name"]} val_len={len(c["value"])}')

        # Navigate and check
        print('\nNavigating...')
        await page.goto('https://www.toutiao.com/', wait_until='domcontentloaded', timeout=30000)
        await page.wait_for_timeout(5000)

        # Get cookies AFTER navigation
        cookies2 = await page.context.cookies('https://www.toutiao.com')
        print(f'Cookies after nav: {len(cookies2)}')
        for c in cookies2[:10]:
            print(f'  {c["domain"]} | {c["name"][:30]:30s} | val_len={len(c["value"])} | path={c["path"]}')

        # Check login state via JS
        result = await page.evaluate('''() => {
            const loginBtns = document.querySelectorAll('[class*="login"]');
            const userAvatars = document.querySelectorAll('[class*="user-avatar"]');
            const logoutBtns = document.querySelectorAll('[class*="logout"], [class*="退出"]');
            return {
                loginBtns: loginBtns.length,
                userAvatars: userAvatars.length,
                logoutBtns: logoutBtns.length,
                bodyText: document.body.innerText.substring(0, 200)
            };
        }''')
        print(f'\nJS check: loginBtns={result["loginBtns"]}, userAvatars={result["userAvatars"]}, logoutBtns={result["logoutBtns"]}')
        print(f'Body: {result["bodyText"]}')

        await browser.close()

asyncio.run(main())
