"""Opt-in browser smoke test against the local Flask app on port 5086.

Uses public Binance stock/ETF quotes. Screenshots go to the system temp folder.
"""
import re
from pathlib import Path
from tempfile import gettempdir
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import expect, sync_playwright


def results(page):
    page.locator("#rows tr").first.wait_for(timeout=120_000)


def finished(page):
    page.wait_for_function("document.querySelector('#refresh').disabled === false", timeout=300_000)


def select_stock(page, symbol, asset_type="STOCK"):
    page.locator("#chooseStock").click()
    page.locator("#assetType").select_option(asset_type)
    page.locator("#search").fill(symbol)
    page.locator(f'[data-stock="{symbol}"]').click()
    expect(page.locator("#stockTitle")).to_have_text(symbol)
    results(page)


def market_styles(page):
    return page.evaluate("""() => {
        const selectors = ['.nav-link.active', '.header h1', '.status-bar', '.tab-btn',
                           '.pill', '.stat-card', '.stat-card .value', '.table-wrap', 'thead th'];
        return selectors.map(selector => {
            const style = getComputedStyle(document.querySelector(selector));
            return [style.fontFamily, style.fontSize, style.padding, style.borderRadius];
        });
    }""")


with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    page = browser.new_page(viewport={"width": 1440, "height": 1000})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))

    # Drop one series. Successful quotes must stay visible and only the failed
    # series should be requested again when the user retries.
    blocked = {}
    chain_requests = []

    def intercept(route):
        query = parse_qs(urlparse(route.request.url).query)
        chain = (query["expiration"][0], query["root"][0])
        chain_requests.append(chain)
        if not blocked:
            blocked["chain"] = chain
            route.fulfill(status=502, json={"ok": False, "error": "行情读取失败"})
        else:
            route.continue_()

    page.route("**/api/stock-options/chain?*", intercept)
    page.goto("http://127.0.0.1:5086/stock-options")
    results(page)
    finished(page)
    expect(page.locator("#status")).to_contain_text("1 个读取失败")
    requests_before_retry = len(chain_requests)
    page.locator("#retryFailed").click()
    finished(page)
    assert chain_requests[requests_before_retry:] == [blocked["chain"]]
    expect(page.locator("#retryFailed")).to_be_hidden()
    expect(page.locator('th:has([data-sort="apr"])')).to_have_attribute("aria-sort", "descending")
    assert page.locator("#expiration").input_value() == "all"
    aprs = [float(s.strip("%")) for s in page.locator(".apr").all_text_contents() if s != "—"]
    assert aprs and aprs == sorted(aprs, reverse=True)
    assert float(page.locator("#bestApr").inner_text().strip("%")) == aprs[0]
    page.locator('[data-sort="yield"]').click()
    yields = [float(s.strip("%")) for s in page.locator("#rows td:nth-child(2)").all_text_contents()]
    assert yields == sorted(yields, reverse=True)
    page.locator('[data-sort="yield"]').click()
    expect(page.locator('th:has([data-sort="yield"])')).to_have_attribute("aria-sort", "ascending")
    page.locator('[data-sort="apr"]').click()
    page.locator("#autoRefresh").click()
    expect(page.locator("#autoRefresh")).to_have_attribute("aria-pressed", "true")
    page.locator("#autoRefresh").click()

    reference = browser.new_page(viewport={"width": 1440, "height": 1000})
    reference.goto("http://127.0.0.1:5086/options", wait_until="domcontentloaded")
    assert market_styles(page) == market_styles(reference)
    reference.close()

    for width, height, name in [(375, 812, "mobile"), (1440, 1000, "desktop")]:
        page.set_viewport_size({"width": width, "height": height})
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
        boxes = page.locator("#rows tr").first.locator("td").evaluate_all(
            "cells => cells.slice(0,4).map(cell => cell.getBoundingClientRect().toJSON())"
        )
        assert all(0 <= box["left"] < box["right"] <= width and box["bottom"] <= height for box in boxes)
        page.screenshot(path=str(Path(gettempdir()) / f"optiondata-stocks-{name}.png"))

    page.locator('[data-strategy="CALL"]').click()
    expect(page.locator("#rows tr").first.locator("td[title]")).to_have_attribute("title", re.compile(r"股市值$"))
    page.locator("#rows .btn-open").first.click()
    expect(page.locator("#contractCheck")).to_contain_text("标准股票交割", timeout=60_000)
    expect(page.locator("#detailBody")).to_contain_text("被行权总收益率")
    page.locator("#closeDetail").click()

    page.get_by_role("button", name="更多筛选").click()
    page.locator("#fee").fill("")
    expect(page.locator("#rows tr")).to_have_count(0)
    expect(page.locator("#empty")).to_contain_text("有效")
    page.locator("#fee").fill("0.60")
    expiry = page.locator("#expiration option").nth(2).get_attribute("value")
    page.locator("#expiration").select_option(expiry)
    results(page)
    assert all(expiry.split("/")[0] in s for s in page.locator("#rows tr td:nth-child(3)").all_text_contents())
    page.locator("#expiration").select_option("all")
    page.get_by_role("button", name="更多筛选").click()
    page.locator('#term [data-value="30"]').click()
    results(page)
    for text in page.locator("#rows td:nth-child(5)").all_text_contents():
        assert 14 <= float(text.split()[0]) <= 30
    page.locator('#term [data-value="all"]').click()

    select_stock(page, "AAPL")
    page.locator("#favorite").click()
    expect(page.locator("#favorite")).to_have_attribute("aria-pressed", "true")
    page.reload()
    results(page)
    expect(page.locator("#stockTitle")).to_have_text("AAPL")
    expect(page.locator("#favorite")).to_have_attribute("aria-pressed", "true")
    select_stock(page, "SPY", "ETF")
    assert all(symbol.startswith("SPY") for symbol in page.locator("#rows [data-detail]").evaluate_all(
        "buttons => buttons.map(b => b.dataset.detail)"
    ))
    assert not errors, errors
    print("PASS: live cross-expiry ranking, selective retry, responsive columns, filters, details, favorites and stock/ETF navigation")
    browser.close()
