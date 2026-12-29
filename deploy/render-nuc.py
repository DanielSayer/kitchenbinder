#!/usr/bin/python3
"""Render host nginx configuration using the production limits and locations."""

from pathlib import Path
import sys

template = Path(__file__).with_name("nginx.conf.example").read_text()
zones = template[template.index("limit_req_zone "):template.index("# No certificate")]
locations = template[template.index("    server_tokens off;"):]
if not locations.endswith("}\n") or locations.count("listen "):
    raise ValueError("Review production server template")

servers = """server {
    listen 127.0.0.1:8080 default_server;
    server_name _;
    return 444;
}
server {
    listen 127.0.0.1:8080;
    server_name kitchenbinder.app;
    if ($host != kitchenbinder.app) { return 444; }
"""
if sys.argv[1:] == ["maintenance"]:
    print(servers + "    return 503;\n}")
elif sys.argv[1:] == ["serving"]:
    print(zones + servers + """
    # Only host cloudflared is expected to connect. An absent or invalid
    # CF-Connecting-IP leaves the peer address unchanged.
    set_real_ip_from 127.0.0.1;
    real_ip_header CF-Connecting-IP;
    if ($http_x_forwarded_proto = http) { return 308 https://kitchenbinder.app$request_uri; }
    if ($remote_addr = 127.0.0.1) { return 403; }
""" + locations, end="")
else:
    raise SystemExit("Expected serving or maintenance")
