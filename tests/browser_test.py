import json, os, shutil, subprocess, tempfile, time, urllib.request, zipfile, functools, threading, socketserver, http.server
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
PORT = int(os.environ.get("ROUNDABOUT_TEST_PORT", "8180"))
BASE = f"http://127.0.0.1:{PORT}/"

def launch(p):
    exe = os.environ.get("CHROME_PATH") or shutil.which("google-chrome") or shutil.which("chromium")
    return p.chromium.launch(**({"executable_path": exe} if exe else {}), args=["--no-sandbox"])

def ready(page):
    page.goto(BASE)
    page.wait_for_selector("body[data-ready=true]")

def idle(page):
    page.wait_for_selector("#find:not([disabled])", state="attached")

def search(page, consent="all"):
    page.click("#find")
    if page.locator("#decision-dialog[open]").count() == 0:
        page.wait_for_timeout(100)
    if consent:
        page.wait_for_selector("#decision-dialog[open]")
        page.click({"all": "#consent-all", "single": "#consent-allow"}.get(consent, "#consent-decline"))
        if consent == "decline":
            for _ in range(2):
                page.wait_for_timeout(100)
                page.wait_for_selector("#decision-dialog[open]")
                page.click("#consent-decline")
    idle(page)

def main():
    env = dict(os.environ, PORT=str(PORT))
    server = subprocess.Popen(["node", "scripts/serve.mjs"], cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    passed = []
    try:
        for _ in range(50):
            try:
                urllib.request.urlopen(BASE, timeout=.2)
                break
            except Exception:
                time.sleep(.1)
        with sync_playwright() as p:
            browser = launch(p)
            errors = []

            def new_page(**kw):
                ctx = browser.new_context(viewport={"width": 1440, "height": 1000}, accept_downloads=True, **kw)
                page = ctx.new_page()
                page.on("pageerror", lambda e: errors.append(str(e)))
                return ctx, page

            ctx, page = new_page()
            peer_requests = []
            page.on("request", lambda r: peer_requests.append(r.url) if any(f":{PORT+i}/" in r.url for i in (1,2,3)) else None)
            ready(page)
            assert not peer_requests
            search(page, "decline")
            assert not peer_requests
            assert "No valid exchange found" in page.inner_text("#results")
            passed.append("declining consent contacts no team")

            search(page, "all")
            assert len(peer_requests) == 9, peer_requests
            assert "No direct swap available. 3 circular exchanges" in page.inner_text("#results")
            assert "Parent-teacher" not in page.inner_text("#trace-table")
            passed.append("approved cross-origin search finds circular exchanges")

            page.click("[data-option='1']")
            assert page.locator("#results .transfers tbody tr").count() == 4
            page.click("[data-option='0']")
            page.click("#save-exchange")
            page.wait_for_selector("#decision-dialog[open]")
            page.click("#confirm-cancel")
            idle(page)
            assert page.inner_text("#proposal-count") == "0"
            passed.append("cancelling a save leaves no proposal")

            page.click("#save-exchange")
            page.wait_for_selector("#decision-dialog[open]")
            page.click("#confirm-save")
            page.wait_for_selector("#view-proposals:not(.hidden)")
            assert page.locator(".proposal").count() == 1
            with page.expect_download() as d:
                page.click("[data-calendar='0']")
            ics = Path(d.value.path()).read_text()
            assert "BEGIN:VCALENDAR" in ics and "STATUS:TENTATIVE" in ics
            with page.expect_download() as d:
                page.click("[data-download='0']")
            txt = Path(d.value.path()).read_text()
            assert "Draft only" in txt and "Parent-teacher" not in txt
            page.reload()
            page.wait_for_selector("body[data-ready=true]")
            assert page.inner_text("#proposal-count") == "1"
            page.click(".nav[data-view=proposals]")
            page.click("[data-delete='0']")
            assert page.inner_text("#proposal-count") == "0"
            passed.append("saving, exporting, persistence, and removing proposals")

            page.click(".nav[data-view=exchange]")
            page.uncheck("[data-team=riverside]")
            page.uncheck("[data-team=hilltop]")
            page.click("#find")
            page.wait_for_selector("#decision-dialog[open]")
            page.click("#consent-allow")
            idle(page)
            assert "No valid exchange found" in page.inner_text("#results")
            page.check("[data-team=riverside]")
            page.check("[data-team=hilltop]")
            passed.append("team selection changes the search")

            page.fill("#chat-input", "Find the shortest exchange")
            page.click("#chat-form button")
            page.wait_for_selector("#decision-dialog[open]")
            page.click("#consent-all")
            idle(page)
            assert "3-person exchange" in page.inner_text("#chat")
            page.fill("#chat-input", "Show my saved proposals")
            page.click("#chat-form button")
            idle(page)
            assert "no saved proposals" in page.inner_text("#chat")
            passed.append("chat interface runs the agent network")

            page.click("#settings-button")
            page.check("input[name=mode][value=byok]")
            page.click("#settings-form button[type=submit]")
            assert "Enter an API key" in page.inner_text("#settings-error")
            page.fill("#api-key", "browser-test-key")
            page.click("#settings-form button[type=submit]")
            assert "browser-test-key" not in page.evaluate("JSON.stringify(localStorage)")
            page.click("#settings-button")
            page.click("#clear-key")
            page.click("#close-settings")
            assert page.inner_text("#mode-label") == "Local planner"
            passed.append("BYOK settings keep keys out of persistent storage")

            page.click(".nav[data-view=publish]")
            page.fill("#pub-name", "Test Kitchen")
            page.check("#pub-consent")
            with page.expect_download() as d:
                page.click("#publish-form button[type=submit]")
            with tempfile.TemporaryDirectory() as tmp:
                with zipfile.ZipFile(d.value.path()) as z:
                    assert z.testzip() is None
                    z.extractall(tmp)
                manifest = json.loads(Path(tmp, "agent-manifest.json").read_text())
                assert manifest["networks"][0]["name"] == "test_kitchen_shifts"

                class Handler(http.server.SimpleHTTPRequestHandler):
                    def end_headers(self):
                        self.send_header("Access-Control-Allow-Origin", "*")
                        super().end_headers()
                    def log_message(self, *args): pass
                httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=tmp))
                threading.Thread(target=httpd.serve_forever, daemon=True).start()
                exported = f"http://127.0.0.1:{httpd.server_address[1]}/"
                try:
                    tp = ctx.new_page()
                    tp.on("pageerror", lambda e: errors.append(str(e)))
                    tp.goto(exported)
                    tp.click("#run-team")
                    expect(tp.locator("#team-output")).to_contain_text("Test Kitchen")
                    tp.close()

                    page.click(".nav[data-view=exchange]")
                    page.select_option("#role", "cook")
                    page.select_option("#shift", "wed-early")
                    while page.locator(".avail.on").count():
                        page.locator(".avail.on").first.click()
                    page.click("[data-shift='fri-late']")
                    page.select_option("#fixed", "")
                    page.click("#apply-profile")
                    for t in ("hilltop", "riverside", "westbridge"):
                        page.uncheck(f"[data-team={t}]")
                    page.locator(".connect-more summary").click()
                    page.fill("#custom-peer-url", exported + "test_kitchen_shifts")
                    page.click("#custom-peer-form button")
                    search(page, "single")
                    assert "1 direct swap available" in page.inner_text("#results"), page.inner_text("#results") + page.inner_text("#trace-table")
                    passed.append("published team ZIP runs independently and connects as a custom peer")

                    page.click(".nav[data-view=activity]")
                    page.fill("#inspect-url", exported + "test_kitchen_shifts")
                    page.click("#inspect-form button")
                    page.locator("#decision-dialog button", has_text="Inspect").click()
                    expect(page.locator("#inspect-result")).to_contain_text("Valid network")
                    passed.append("network inspector validates a public network")
                finally:
                    httpd.shutdown()
            ctx.close()

            ctx, page = new_page()
            page.goto(f"http://127.0.0.1:{PORT+1}/teams/hilltop/")
            page.wait_for_selector("body[data-ready=true]")
            page.click("#run-team")
            expect(page.locator("#team-output")).to_contain_text("Hilltop Care Home")
            assert page.locator("#team-table tbody tr").count() == 4
            passed.append("independent team page runs its own agents")
            ctx.close()

            ctx = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
            page = ctx.new_page()
            page.on("pageerror", lambda e: errors.append(str(e)))
            ready(page)
            assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")
            search(page, "all")
            assert "3 circular exchanges" in page.inner_text("#results")
            assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")
            passed.append("mobile layout works without horizontal overflow")
            ctx.close()

            assert not errors, errors
            browser.close()
        for name in passed:
            print("PASS", name)
        print(f"{len(passed)} browser tests passed")
    finally:
        server.terminate()
        server.wait(timeout=5)

if __name__ == "__main__":
    main()
