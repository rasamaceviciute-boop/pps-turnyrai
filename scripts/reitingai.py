"""Parsiunčia LSTA Lietuvos reitingą (vyrai ir moterys) į reitingai.json.
Imama vardas, pavardė, vieta reitinge ir reitingo taškai."""
import json, re, html, urllib.request, datetime, os
URL = "https://rezultatai.stalotenisas.lt/organizations/1/public/rankings/1?gender={}"
out = {"atnaujinta": datetime.date.today().isoformat()}
for g in ("male", "female"):
    req = urllib.request.Request(URL.format(g), headers={"User-Agent": "Mozilla/5.0"})
    s = urllib.request.urlopen(req, timeout=60).read().decode("utf-8")
    page = json.loads(html.unescape(re.search(r'data-page="([^"]*)"', s).group(1)))
    props = page["props"]
    players = props["rankingData"]["players"]
    out["reitingo_data"] = next((d["date"] for d in props["rankingDates"] if d["id"] == props["selectedRankingDateId"]), "")
    out[g] = [[p["name"].strip(), p["surname"].strip(), int(p["rank"]), float(p.get("points") or 0)] for p in players if p.get("rank")]
    if len(out[g]) < 50:
        raise SystemExit(f"Per mažai žaidėjų ({g}): {len(out[g])}")
path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "reitingai.json")
with open(path, "w", encoding="utf-8") as f:
    json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
print("vyrai", len(out["male"]), "moterys", len(out["female"]), out["reitingo_data"])
