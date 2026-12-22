"""Only unauthenticated /me and preflight requests. Never issue a credential POST."""
import http.client
import json
import re

LOCAL = "http://localhost:5173"
LOOPBACK = "http://127.0.0.1:5173"
DENIED = "https://denied.example.com"
PREFLIGHT = {
    "Origin": LOCAL,
    "Access-Control-Request-Method": "POST",
    "Access-Control-Request-Headers": "content-type,x-mallverse-csrf",
}
CHECKS = [
    ("GET", {}, 401),
    ("GET", {"Origin": LOCAL}, 401),
    ("GET", {"Origin": LOOPBACK}, 401),
    ("GET", {"Origin": DENIED}, 403),
    ("OPTIONS", PREFLIGHT, 200),
    ("OPTIONS", PREFLIGHT | {"Origin": DENIED}, 400),
    ("OPTIONS", PREFLIGHT | {"Access-Control-Request-Method": "DELETE"}, 400),
    ("OPTIONS", PREFLIGHT | {"Access-Control-Request-Headers": "x-other"}, 400),
]


def contract(port, method, headers, expected):
    route = "me" if method == "GET" else "login"
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        connection.request(method, "/api/v1/auth/" + route, headers=headers)
        response = connection.getresponse()
        body = response.read()
    finally:
        connection.close()

    if response.status != expected or response.getheader("Set-Cookie") is not None:
        raise ValueError(f"Unexpected status or cookie on port {port}")
    request_id = response.getheader("X-Request-ID")
    if method == "GET":
        body = json.loads(body)
        if not re.fullmatch("[0-9a-f]{32}", request_id or "") or body.pop("request_id") != request_id:
            raise ValueError(f"Invalid request ID on port {port}")
        if response.getheader("Cache-Control") != "no-store":
            raise ValueError(f"Unexpected cache policy on port {port}")
    elif request_id is not None:
        raise ValueError(f"Unexpected preflight request ID on port {port}")

    relevant = {
        key.lower(): value for key, value in response.getheaders()
        if key.lower().startswith("access-control-") or key.lower() in {"content-type", "cache-control", "vary"}
    }
    return response.status, relevant, body


if __name__ == "__main__":
    for index, case in enumerate(CHECKS, 1):
        reference = contract(8000, *case)
        candidate = contract(8001, *case)
        if candidate != reference:
            keys = set(reference[1]) | set(candidate[1])
            changes = [k for k in keys if reference[1].get(k) != candidate[1].get(k)]
            raise SystemExit(f"Case {index} mismatch in headers {changes} or response body")
        print(f"Case {index} matched {case[0]} {case[2]}")
