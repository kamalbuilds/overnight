"""Drives the built app in a real browser over CDP (browser-harness).

Run:  BU_NAME=<name> BU_CDP_WS=<ws url> browser-harness -c "$(cat e2e/drive.py)"
Env:  E2E_URL (default http://localhost:4173), E2E_WIDTH (default 1200),
      E2E_MODE=pages|try|play (default pages; play presses the one button, on the home page for the Spiko run),
      E2E_RUN=spiko|roll|sealed|treasury|classic (try and play, default spiko), E2E_BREAK=N (play: no network from step N)
"""
import os, json, time, base64

URL = os.environ.get("E2E_URL", "http://localhost:4173")
WIDTH = int(os.environ.get("E2E_WIDTH", "1200"))
MODE = os.environ.get("E2E_MODE", "pages")
SHOTS = os.environ.get("E2E_SHOTS", "shots")

errors = []


def drain():
    for e in drain_events():
        m, p = e.get("method"), e.get("params", {})
        if m == "Runtime.consoleAPICalled" and p.get("type") in ("error", "assert"):
            errors.append("console: " + " ".join(str(a.get("value", a.get("description"))) for a in p["args"]))
        elif m == "Runtime.exceptionThrown":
            d = p["exceptionDetails"]
            errors.append("exception: " + d.get("exception", {}).get("description", d.get("text", "")))
        elif m == "Log.entryAdded" and p["entry"]["level"] == "error":
            errors.append("log: " + p["entry"]["text"] + " " + p["entry"].get("url", ""))


def wait(expr, seconds=60):
    end = time.time() + seconds
    while time.time() < end:
        drain()
        if js(expr):
            return
        time.sleep(0.5)
    raise SystemExit("timed out waiting for: " + expr + "\n" + js("document.querySelector('main').innerText")[:1500])


def shot(name):
    size = cdp("Page.getLayoutMetrics")["cssContentSize"]
    data = cdp(
        "Page.captureScreenshot",
        captureBeyondViewport=True,
        clip={"x": 0, "y": 0, "width": WIDTH, "height": min(size["height"], 16000), "scale": 1},
    )["data"]
    with open(f"{SHOTS}/{name}-{WIDTH}.png", "wb") as f:
        f.write(base64.b64decode(data))
    over = js("document.documentElement.scrollWidth - document.documentElement.clientWidth")
    if over > 0:
        errors.append(f"layout: {name} scrolls sideways by {over}px at {WIDTH}")
    print("shot", name, WIDTH)


def go(path):
    js(f"history.pushState(null, '', '/{path}'); dispatchEvent(new PopStateEvent('popstate'))")
    time.sleep(1)


def click(text):
    ok = js(
        "(() => { const b = [...document.querySelectorAll('main button')].find(b => !b.disabled && b.textContent.trim() === "
        + json.dumps(text)
        + "); if (b) b.click(); return !!b; })()"
    )
    if not ok:
        raise SystemExit("no enabled button: " + text)


new_tab("about:blank")
for domain in ("Runtime", "Log", "Page"):
    cdp(domain + ".enable")
drain_events()
cdp("Emulation.setDeviceMetricsOverride", width=WIDTH, height=900, deviceScaleFactor=1, mobile=WIDTH < 500)
cdp("Emulation.setEmulatedMedia", features=[{"name": "prefers-reduced-motion", "value": "reduce"}])
cdp("Page.navigate", url=URL + "/")
wait("!!document.querySelector('h1')")

if MODE == "pages":
    shot("home")
    go("why")
    wait("document.body.innerText.includes('Token addresses') && !document.body.innerText.includes('Reading mainnet') && [...document.querySelectorAll('[data-metric]')].every(d => /\\d/.test(d.textContent))", 90)
    shot("why")
    go("proof")
    wait("!!document.querySelector('[data-trail]') && [...document.querySelectorAll('[data-metric]')].every(d => /\\d/.test(d.textContent)) && !document.body.innerText.includes('Reading it again')", 90)
    shot("proof")
    go("try")
    time.sleep(4)
    shot("try-start")
    go("desk")
    wait("!document.body.innerText.includes('Reading the contract')")
    shot("desk")
else:
    run = os.environ.get("E2E_RUN", "spiko")
    store = "overnight.try.v1" if run == "classic" else f"overnight.{run}.v1"
    go(f"try/{run}")
    wait("!!document.querySelector('[data-steps]')")
    if MODE == "play":
        click("Play the whole repo")
        started = time.time()
        total = js("document.querySelectorAll('[data-steps] > li').length")
        cut = int(os.environ.get("E2E_BREAK", "0"))
        if cut:
            wait(f"document.querySelectorAll('[data-steps] [data-state=done]').length >= {cut - 1}", 240)
            cdp("Network.enable")
            cdp("Network.emulateNetworkConditions", offline=True, latency=0, downloadThroughput=-1, uploadThroughput=-1)
        end = "document.querySelector('[data-now] h2')?.textContent === 'Done' || !!document.querySelector('[data-now] [data-failure]')"
        wait(end, 600)
        print("PLAYED", js("document.querySelectorAll('[data-steps] [data-state=done]').length"), "steps of", total, "in", round(time.time() - started), "s")
        print("STATUS", js("document.querySelector('[data-play] p')?.textContent ?? ''"), "|", js("document.querySelector('[data-now] [data-failure]')?.textContent ?? ''"))
        if cut:
            cdp("Network.emulateNetworkConditions", offline=False, latency=0, downloadThroughput=-1, uploadThroughput=-1)
            shot(f"play-{run}-stopped")
            click("Play the rest")
            time.sleep(1)
            wait(end, 600)
            print("RESUMED", js("document.querySelectorAll('[data-steps] [data-state=done]').length"), "steps")
    n = 0
    while js("document.querySelector('[data-now] h2')?.textContent !== 'Done'"):
        n += 1
        title = js("document.querySelector('[data-now] h2').textContent")
        wait("!!document.querySelector('[data-now] [data-moves]')", 60)
        shot(f"{run}-{n:02d}-before")
        label = js("document.querySelector('[data-now] [data-primary]').textContent")
        click(label)
        time.sleep(1)
        wait(
            f"document.querySelectorAll('[data-steps] [data-state=done]').length >= {n} || !!document.querySelector('[data-now] [data-failure]')",
            240,
        )
        fail = js("document.querySelector('[data-now] [data-failure]')?.textContent ?? ''")
        if js("document.querySelectorAll('[data-steps] [data-state=done]').length") < n:
            shot(f"{run}-{n:02d}-failed")
            raise SystemExit(f"step {title} failed: {fail}")
        print(n, title, "|", js(f"document.querySelectorAll('[data-steps] [data-state=done]')[{n - 1}].innerText").replace("\n", " "))
    time.sleep(8)
    shot(f"{run}-done")
    hashes = js("JSON.parse(sessionStorage.getItem('" + store + "')).done.flatMap(d => d.hashes)")
    print("HASHES", json.dumps(hashes))
    go("desk")
    wait("!!document.querySelector('[data-row]')", 90)
    time.sleep(3)
    shot(f"desk-after-{run}")

drain()
cdp("Emulation.clearDeviceMetricsOverride")
print("ERRORS", len(errors))
for e in errors:
    print("  ", e)
