"""Exercise the real nginx proxy on disposable loopback ports without Docker."""

import http.client
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import time

root = Path(__file__).resolve().parent
nginx = sys.argv[1] if len(sys.argv) > 1 else "nginx"
host = "kitchenbinder.app"


class Upstream(BaseHTTPRequestHandler):
    def do_GET(self):
        assert self.headers["X-Prep-Sheet-Client-IP"] == "2001:db8::5"
        assert self.headers["X-Prep-Sheet-Proxy-Secret"] == "fixture"
        assert not self.headers.get("CF-Connecting-IP") and not self.headers.get("X-Forwarded-For")
        self.send_response(200)
        self.end_headers()


def request(address, domain=host, length=0, scheme='https'):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
    headers = {"Host": domain, "X-Forwarded-Proto": scheme, "X-Forwarded-For": "spoof", "X-Prep-Sheet-Client-IP": "spoof",
               "X-Prep-Sheet-Proxy-Secret": "spoof", "Content-Length": str(length)}
    if address:
        headers["CF-Connecting-IP"] = address
    try:
        conn.request("GET", "/health/ready", headers=headers)
        return conn.getresponse().status
    finally:
        conn.close()


with tempfile.TemporaryDirectory() as directory, HTTPServer(("127.0.0.1", 0), Upstream) as upstream:
    threading.Thread(target=upstream.serve_forever, daemon=True).start()
    proxy = (root / "nginx-proxy.conf").read_text().replace("PUBLIC_HOST", host).replace(
        "include /etc/nginx/private/prep-sheet-proxy-secret.conf;",
        'proxy_set_header X-Prep-Sheet-Proxy-Secret "fixture";'
    ).replace("127.0.0.1:3001", f"127.0.0.1:{upstream.server_port}")
    for mode in ("maintenance", "serving"):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        config = subprocess.check_output([sys.executable, root / "render-nuc.py", mode], text=True)
        assert config.count("listen ") == config.count("listen 127.0.0.1:8080") == 2
        config = config.replace(":8080", f":{port}").replace(
            "include /etc/nginx/snippets/prep-sheet-proxy.conf;", proxy
        ).replace("/var/log/nginx/prep-sheet-error.log", "stderr")
        path = Path(directory) / "nginx.conf"
        path.write_text("""daemon off; pid nginx.pid; error_log stderr; events {}
http {
    access_log off;
    client_body_temp_path body;
    proxy_temp_path proxy;
    fastcgi_temp_path fastcgi;
    uwsgi_temp_path uwsgi;
    scgi_temp_path scgi;
""" + config + "}")
        process = subprocess.Popen([nginx, "-p", directory, "-c", path, "-e", "stderr"])
        try:
            for _ in range(100):
                try:
                    status = request("2001:db8::5")
                    break
                except ConnectionRefusedError:
                    time.sleep(0.02)
            else:
                raise RuntimeError("nginx did not start")
            assert status == (503 if mode == "maintenance" else 200), status
            try:
                request("192.0.2.3", "unknown.invalid")
                raise AssertionError("Unknown host accepted")
            except http.client.RemoteDisconnected:
                pass
            if mode == "serving":
                assert request("192.0.2.3", scheme="http") == 308
                assert request(None) == request("invalid") == 403
                assert request("192.0.2.3", length=16385) == 413
        finally:
            process.terminate()
            process.wait(timeout=5)
    upstream.shutdown()
print("NUC maintenance, origin identity, proxy secret and request limit passed")
