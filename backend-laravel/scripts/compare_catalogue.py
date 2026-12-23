"""Bounded, read-only FastAPI versus Laravel catalogue comparison. Python 3.10+."""

import http.client
import json
import re
import time
from collections import Counter
from decimal import Decimal
from email.utils import parsedate_to_datetime
from urllib.parse import quote, urlencode

ROOT = "/api/v1/malls"
MALL = "/mallverse"
PRODUCTS = MALL + "/products"
DETAIL = MALL + "/stores/nextech/products/"
REQUEST_ID = re.compile(r"[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}")


def cache_policy(response, port):
    # The client rejects private/no-cache/no-store and caps its TTL at max-age.
    # Neither backend should advertise a separate HTTP freshness window.
    directives = {part.split("=", 1)[0].strip().lower()
                  for part in response.getheader("Cache-Control", "").split(",") if part.strip()}
    if response.status != 200:
        return "error"
    if directives & {"private", "no-cache", "no-store"}:
        return "application cache disabled"
    if directives - {"no-transform", "must-revalidate"} or response.getheader("Set-Cookie"):
        return "unexpected catalogue policy"
    expires = response.getheader("Expires")
    if expires and parsedate_to_datetime(expires) > parsedate_to_datetime(response.getheader("Date")):
        return "positive HTTP freshness"
    if port == 8001 and "*" not in response.getheader("Vary", "").replace(" ", "").split(","):
        return "missing HTTP reuse guard"
    return "application only"


def fetch(port, path, method):
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=6)
    try:
        start = time.perf_counter()
        connection.request(method, ROOT + path, headers={"X-Request-ID": "ignored-client-id"})
        response = connection.getresponse()
        body = response.read()
        elapsed = (time.perf_counter() - start) * 1000
    finally:
        connection.close()
    request_id = response.getheader("X-Request-ID", "")
    if not REQUEST_ID.fullmatch(request_id):
        raise ValueError(f"Invalid request ID on port {port}")
    data = json.loads(body, parse_float=Decimal)
    if response.status >= 400 and data.pop("request_id", None) != request_id:
        raise ValueError(f"Inconsistent problem request ID on port {port}")
    contract = {
        "status": response.status,
        "cache-policy": cache_policy(response, port),
        "content-type": response.getheader("Content-Type"),
        "allow": response.getheader("Allow"),
        "json": data,
    }
    return contract, len(body), elapsed


def difference(left, right, at="response"):
    if type(left) is not type(right):
        return at + " type"
    if isinstance(left, dict):
        if left.keys() != right.keys():
            return at + " fields"
        for key in left:
            mismatch = difference(left[key], right[key], f"{at}.{key}")
            if mismatch:
                return mismatch
    elif isinstance(left, list):
        if len(left) != len(right):
            return at + " length"
        for index, (a, b) in enumerate(zip(left, right)):
            mismatch = difference(a, b, f"{at}[{index}]")
            if mismatch:
                return mismatch
    elif left != right:
        return at + " value"
    return None


def main():
    totals = Counter()
    failures = []

    def compare(group, path, status=200, method="GET", sample=False):
        reference, _, reference_ms = fetch(8000, path, method)
        candidate, size, elapsed = fetch(8001, path, method)
        totals[group] += 1
        mismatch = difference(reference, candidate)
        if status == 200 and reference["cache-policy"] != "application only":
            mismatch = "reference cache-policy"
        if mismatch or reference["status"] != status:
            failures.append((group, totals[group], reference["status"], candidate["status"], mismatch))
        if sample:
            print(f"{group:10} Laravel {size:6} bytes, {elapsed:6.1f} ms | FastAPI {reference_ms:6.1f} ms")
        return reference["json"]

    compare("malls", "", sample=True)
    compare("floors", MALL + "/floors", sample=True)
    stores = compare("stores", MALL + "/stores", sample=True)
    products = compare("products", PRODUCTS, sample=True)
    if len(products["items"]) != 8 or len(stores["items"]) != 20:
        raise ValueError("Unexpected development catalogue size")
    for i, product in enumerate(products["items"]):
        path = MALL + "/stores/" + quote(product["store"]["slug"], safe="") + "/products/" + quote(product["product_code"], safe="")
        compare("detail", path, sample=i == 0)
        compare("variants", path + "/variants", sample=i == 0)

    for query in ["floor=G&status=active", "status=planned", "floor=L1", "floor=missing"]:
        compare("stores", MALL + "/stores?" + query)
    for query in [
        "store=nextech&category=electronics", "store=missing", "category=absent",
        "in_stock=true", "in_stock=off", "q=Headphones", "q=%20elec-lp-001%20",
        "q=100%25", "q=_", "q=%5C", "limit=100", "limit=1.0", "q=missing-catalogue-item",
    ]:
        compare("products", PRODUCTS + "?" + query)

    for sort in ["product_code_asc", "name_asc", "price_asc", "price_desc"]:
        params = {"limit": 3, "sort": sort, "q": " ELEC ", "store": "nextech"}
        for page in range(3):
            result = compare("products", PRODUCTS + "?" + urlencode(params))
            token = result["pagination"]["next_cursor"]
            if page == 0:
                if not token:
                    raise ValueError("Missing reference cursor")
                compare("errors", PRODUCTS + "?cursor=" + quote(token), 422)
            if not token:
                break
            params.update(cursor=token, q="ELEC")

    planned = next(s["slug"] for s in stores["items"] if s["status"] == "planned")
    for path in ["/missing/floors", DETAIL + "UNKNOWN", MALL + "/stores/" + quote(planned, safe="") + "/products/ELEC-HP-001/variants"]:
        compare("errors", path, 404)
    for path in ["/Bad%20Mall/floors", MALL + "/stores?status=archived", MALL + "/stores?floor=", DETAIL + "Bad%24Code"]:
        compare("errors", path, 422)
    for query in ["limit=0", "limit=101", "cursor=bad!", "cursor=", "sort=bogus", "q=%20%20", "q=", "in_stock=maybe", "category=Bad"]:
        compare("errors", PRODUCTS + "?" + query, 422)
    compare("errors", PRODUCTS, 405, "OPTIONS")

    print("Compared", sum(totals.values()), "pairs", dict(totals))
    print("Catalogue cache policy comparisons:", sum(totals.values()) - totals["errors"])
    for failure in failures:
        print("Mismatch (group, case, reference status, Laravel status, location)", failure)
    if failures:
        raise SystemExit(1)
    print("All compared contracts matched.")


if __name__ == "__main__":
    main()
