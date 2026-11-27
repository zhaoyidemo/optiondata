"""Run against Flask on port 5086. Browser-only fixtures never enter the app."""
from datetime import date, timedelta

from playwright.sync_api import expect, sync_playwright


def quoted_chain(route):
    expiry = (date.today() + timedelta(days=14)).strftime("%y%m%d")
    tickers = {}
    for strike in range(70, 101):
        symbol = f"ETH-{expiry}-{strike}-P"
        tickers[symbol] = dict(symbol=symbol, bidPrice="2", askPrice="2.2", volume="2")
    route.fulfill(json={"ok": True, "tickers": tickers})


with sync_playwright() as playwright:
    browser = playwright.chromium.launch()
    page = browser.new_page(viewport={"width": 375, "height": 812})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.route("**/api/spot-price?*", lambda r: r.fulfill(json={"ok": True, "price": 100}))
    page.route("**/api/options-tickers?*", quoted_chain)
    page.goto("http://127.0.0.1:5086/options")
    expect(page.locator("#tableBody tr")).to_have_count(25)
    expect(page.locator("#statTotal")).to_have_text("31")
    expect(page.locator(".profile-bars button")).to_have_count(1)
    page.locator("#next").click()
    expect(page.locator("#tableBody tr")).to_have_count(6)
    page.locator('#optionsTable [data-key="strike"] button').click()
    expect(page.locator("#page")).to_have_text("1 / 2")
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
    assert not errors, errors
    browser.close()
    print("PASS workspace navigation, theme, pagination, sorting, accessible dialogs and grid retry")
