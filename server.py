import os
import traceback

import requests
from flask import Flask, jsonify, redirect, render_template, request, url_for
import equity_options

from grid_optimizer import (
    DEFAULT_FEE_RATE,
    DEFAULT_INVESTMENT,
    DEFAULT_LEVERAGE,
    GRID_SYMBOL_CONFIGS,
    SUPPORTED_GRID_SYMBOLS,
    optimize_grid,
)

app = Flask(__name__, static_folder="static")

# 币安 API 基础 URL（可通过环境变量覆盖，用于代理或切换域名）
BINANCE_API_BASE = os.environ.get("BINANCE_API_BASE", "https://api.binance.com")
BINANCE_EAPI_BASE = os.environ.get("BINANCE_EAPI_BASE", "https://eapi.binance.com")

SUPPORTED_COINS = ["ETH", "BTC"]


def fetch_spot_price(coin: str) -> float:
    url = f"{BINANCE_API_BASE}/api/v3/ticker/price?symbol={coin}USDT"
    r = requests.get(url, timeout=10)
    r.raise_for_status()
    return float(r.json()["price"])


def fetch_option_tickers(coin: str) -> dict:
    """Fetch all option tickers and return dict keyed by symbol."""
    url = f"{BINANCE_EAPI_BASE}/eapi/v1/ticker"
    r = requests.get(url, timeout=15)
    r.raise_for_status()
    prefix = f"{coin}-"
    result = {}
    for t in r.json():
        sym = t.get("symbol", "")
        if sym.startswith(prefix):
            result[sym] = t
    return result


@app.route("/")
def index():
    return redirect(url_for("stock_options_page"))


@app.route("/static/options.html", defaults={"endpoint": "options_page"})
@app.route("/static/grid.html", defaults={"endpoint": "grid_page"})
@app.route("/static/stock-options.html", defaults={"endpoint": "stock_options_page"})
def legacy_page(endpoint):
    target = url_for(endpoint)
    if request.query_string:
        target += "?" + request.query_string.decode("latin-1")
    return redirect(target, code=308)


@app.route("/options")
def options_page():
    return render_template("options.html")


@app.route("/grid")
def grid_page():
    return render_template("grid.html")


@app.route("/api/health")
def health():
    return jsonify({"ok": True})


@app.route("/stock-options")
def stock_options_page():
    return render_template("stock-options.html")


@app.route("/api/stock-options/<action>")
def stock_options_api(action):
    try:
        symbol = request.args.get("symbol", "MSTR").strip().upper()
        if action == "catalog":
            data = equity_options.catalog()
        elif action == "overview":
            data = equity_options.overview(symbol)
        elif action == "chain":
            data = equity_options.chain(symbol, request.args.get("expiration", ""),
                                        request.args.get("root", symbol))
        elif action == "contract":
            data = equity_options.contract_details(symbol, request.args.get("contract", ""))
        else:
            return jsonify({"ok": False, "error": "Unknown endpoint"}), 404
        return jsonify({"ok": True, **data})
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except equity_options.EquityDataError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 502


@app.route("/api/spot-price")
def api_spot_price():
    coin = request.args.get("coin", "ETH").upper()
    if coin not in SUPPORTED_COINS:
        return jsonify({"ok": False, "error": f"Unsupported coin: {coin}"}), 400
    try:
        price = fetch_spot_price(coin)
        return jsonify({"ok": True, "coin": coin, "price": price})
    except Exception as e:
        tb = traceback.format_exc()
        print(f"[ERROR] /api/spot-price?coin={coin}\n{tb}")
        return jsonify({"ok": False, "error": str(e), "trace": tb}), 500


@app.route("/api/options-tickers")
def api_options_tickers():
    coin = request.args.get("coin", "ETH").upper()
    if coin not in SUPPORTED_COINS:
        return jsonify({"ok": False, "error": f"Unsupported coin: {coin}"}), 400
    try:
        tickers = fetch_option_tickers(coin)
        return jsonify({"ok": True, "coin": coin, "count": len(tickers), "tickers": tickers})
    except Exception as e:
        tb = traceback.format_exc()
        print(f"[ERROR] /api/options-tickers?coin={coin}\n{tb}")
        return jsonify({"ok": False, "error": str(e), "trace": tb}), 500


@app.route("/api/grid-optimize")
def api_grid_optimize():
    symbol = request.args.get("symbol", "MUUSDT").upper().strip()
    if symbol not in SUPPORTED_GRID_SYMBOLS:
        return jsonify({"ok": False, "error": f"Unsupported grid symbol: {symbol}"}), 400

    try:
        investment = float(request.args.get("investment", DEFAULT_INVESTMENT))
        leverage = int(request.args.get("leverage", DEFAULT_LEVERAGE))
        fee_bps = float(request.args.get("feeBps", DEFAULT_FEE_RATE * 10000))
        range_rate_text = request.args.get("rangeRate", "").strip().lower()
        range_rate = (
            None if range_rate_text in {"", "auto"} else float(range_rate_text)
        )

        max_leverage = GRID_SYMBOL_CONFIGS[symbol]["maxLeverage"]
        if not 1 <= leverage <= max_leverage:
            raise ValueError(
                f"Leverage must be between 1 and {max_leverage}"
            )
        data = optimize_grid(
            symbol=symbol,
            investment=investment,
            leverage=leverage,
            fee_rate=fee_bps / 10000,
            force_refresh=False,
            range_rate=range_rate,
        )
        return jsonify({"ok": True, "data": data})
    except ValueError as e:
        return jsonify({"ok": False, "error": str(e)}), 400
    except Exception as e:
        tb = traceback.format_exc()
        print(f"[ERROR] /api/grid-optimize?symbol={symbol}\n{tb}")
        return jsonify({"ok": False, "error": str(e)}), 502


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    print(f"Starting server on http://localhost:{port}")
    app.run(host="0.0.0.0", port=port, debug=False)
