"""Run against Flask on port 5086. Browser-only fixtures never enter the app."""
from datetime import date, datetime, timedelta, timezone

from playwright.sync_api import expect, sync_playwright


def quoted_chain(route):
    expiry = (date.today() + timedelta(days=14)).strftime("%y%m%d")
    tickers = {}
    for strike in range(1, 207):
        symbol = f"ETH-{expiry}-{strike}-P"
        tickers[symbol] = dict(symbol=symbol, bidPrice="2", askPrice="2.2", volume="2")
    route.fulfill(json={"ok": True, "tickers": tickers})


def stock_quotes(page):
    now = datetime.now(timezone.utc)
    expiry = now + timedelta(days=14)
    expiry_date = expiry.date().isoformat()
    symbols = [{"type": "STOCK", "symbol": f"S{i:03}", "name": f"Stock {i}"} for i in range(105)]
    symbols.append({"type": "STOCK", "symbol": "MSTR", "name": "Strategy"})
    rows = [dict(symbol=f"MSTR-{strike}-P", type="PUT", strike=strike, bid=2, ask=2.2,
                 bidSize=1, multiplier=100, expiresAt=expiry.timestamp() * 1000) for strike in range(1, 207)]
    page.route("**/api/stock-options/catalog?*", lambda r: r.fulfill(json={"ok": True, "symbols": symbols}))
    page.route("**/api/stock-options/overview?*", lambda r: r.fulfill(json={
        "ok": True, "price": 250, "expirations": [{"expirationDate": expiry_date, "rootSymbol": "MSTR"}]}))
    page.route("**/api/stock-options/chain?*", lambda r: r.fulfill(json={
        "ok": True, "expiration": expiry_date, "rows": rows, "missingCount": 0,
        "fetchedAt": now.timestamp() * 1000, "market": {"phase": "MARKET_OPEN"}}))


def check_pages(page, body):
    strikes = []
    wrapper = page.locator(".table-wrap").filter(has=page.locator(body))
    for index, count in enumerate((100, 100, 6), start=1):
        expect(page.locator("#page")).to_have_text(f"{index} / 3")
        expect(page.locator(f"{body} tr")).to_have_count(count)
        strikes.extend(page.locator(f"{body} td:nth-child(4)").all_text_contents())
        assert wrapper.evaluate("el => el.scrollTop") == 0
        if index < 3:
            wrapper.evaluate("el => el.scrollTop = el.scrollHeight")
            page.locator("#next").click()
    assert len(set(strikes)) == 206
    expect(page.locator("#next")).to_be_disabled()
    page.locator("#prev").click()
    expect(page.locator(f"{body} tr")).to_have_count(100)


def check_inline_filters(page, width):
    page.set_viewport_size({"width": width, "height": 900})
    filters = page.locator(".market-filters")
    if width <= 760:
        filters.locator("summary").click()
    toggle = page.get_by_role("button", name="更多筛选")
    panel = page.locator("#advancedFilters")
    expect(panel).to_be_hidden()
    table = page.locator(".table-wrap")
    document_top = "el => el.getBoundingClientRect().top + window.scrollY"
    original_top = table.evaluate(document_top)
    toggle.focus()
    toggle.press("Enter")
    expect(toggle).to_have_attribute("aria-expanded", "true")
    inside = panel.bounding_box()
    outer = filters.bounding_box()
    assert outer["x"] <= inside["x"] and inside["x"] + inside["width"] <= outer["x"] + outer["width"]
    assert inside["y"] + inside["height"] <= outer["y"] + outer["height"] <= table.bounding_box()["y"]
    assert table.evaluate(document_top) > original_top
    page.locator("#fee").fill("1.25")
    expect(toggle).to_contain_text("1.25")
    toggle.click()
    expect(panel).to_be_hidden()
    expect(toggle).to_have_attribute("aria-expanded", "false")
    toggle.click()
    expect(page.locator("#fee")).to_have_value("1.25")
    page.locator("#fee").fill("0.60")
    toggle.click()


with sync_playwright() as playwright:
    browser = playwright.chromium.launch()
    page = browser.new_page(viewport={"width": 375, "height": 812})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.route("**/api/spot-price?*", lambda r: r.fulfill(json={"ok": True, "price": 100}))
    page.route("**/api/options-tickers?*", quoted_chain)
    page.goto("http://127.0.0.1:5086/options")
    expect(page.locator("#statTotal")).to_have_text("206")
    expect(page.locator(".profile-bars button")).to_have_count(1)
    check_pages(page, "#tableBody")
    page.locator('#optionsTable [data-key="strike"] button').click()
    expect(page.locator("#page")).to_have_text("1 / 3")
    page.locator("#tableBody .btn-open").first.click()
    expect(page.locator("#posModal")).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.locator("#posModal")).to_be_hidden()
    page.locator("#themeButton").click()
    theme = page.locator("html").get_attribute("data-theme")
    page.route("**/api/grid-optimize?*", lambda r: r.fulfill(status=502, json={"ok": False}))
    page.locator('nav a[href="/grid"]').click()
    expect(page.locator("#gridRetry")).to_be_visible()
    expect(page.locator("html")).to_have_attribute("data-theme", theme)
    page.locator("#gridRetry").click()
    expect(page.locator(".grid-controls")).to_have_attribute("open", "")
    page.locator("#investment").fill("0")
    page.locator("#analyzeBtn").click()
    expect(page.locator("#status")).to_contain_text("必须大于 0")
    stock_quotes(page)
    page.goto("http://127.0.0.1:5086/stock-options")
    check_pages(page, "#rows")
    page.locator("#chooseStock").click()
    expect(page.locator("#stocks button")).to_have_count(100)
    page.locator("#stockNext").click()
    expect(page.locator("#stocks button")).to_have_count(6)
    page.locator("#closeCatalog").click()
    for width in (375, 1440):
        check_inline_filters(page, width)
    assert not errors, errors
    browser.close()
    print("PASS workspace navigation, theme, pagination, sorting, accessible dialogs and grid retry")
