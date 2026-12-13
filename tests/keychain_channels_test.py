# -*- coding: utf-8 -*-
"""Keychain ↔ kênh (YouTube / TikTok / Facebook) ↔ phone Android (user 7/12/2026: «quản lý kênh, page, tiktok đồng bộ
với Video Manager, Android Phones và Keychain; 1 phone quản lý nhiều account; agent hỏi theo tên kênh hoặc email thì
xác định được kênh + phone»).

  A. link_key: email/tên viết thường, @TikTok bỏ «@», thiếu nền tảng/tài khoản ⇒ rỗng
  B. đồng bộ (app giả có route Video Manager + Android Phones, gọi trong tiến trình như thật): mọi kênh của mọi email,
     một phone nhiều tài khoản, một tài khoản nhiều phone, TikTok/Facebook trên phone thành kênh
  C. tra cứu: theo tên kênh, @handle, id kênh, email, tên phone; khớp trọn trước; ghép Keychain; tài khoản chỉ có trong
     két vẫn ra; email chưa có trong két ghi «not in the Keychain»
  D. nguồn hỏng: Video Manager 404 ⇒ GIỮ kênh cũ + ghi lỗi; một email lỗi token ⇒ giữ kênh cũ của email đó
  E. lưu đĩa: nạp lại còn bảng liên kết; két cũ không có bảng vẫn nạp; không bí mật nào trong bảng
  F. route HTTP: GET /channels?q=, POST /channels/sync, features có «channels»
  G. MCP keychain_channels: cần quyền «keychain», mức đọc thấy, chữ có id phone + gợi ý android_open; refresh đồng bộ
  I. nguồn «browser» (13/12/2026): kênh đọc trong hồ sơ trình duyệt đã đăng nhập — ghi lẻ, đồng bộ không xoá, không
     che việc tự đồng bộ, gộp với Video Manager theo @handle, «chưa có kênh», route POST /channels/browser

Chạy:  python tests/keychain_channels_test.py   (exit 0 = pass). Dữ liệu giả, két trong thư mục tạm, không mạng.
"""
import asyncio
import json
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except AttributeError:
    pass
os.environ["TUBECLI_CODEX_GPT_DIR"] = tempfile.mkdtemp(prefix="kc_chan_codex_")

PASS = FAIL = 0


def check(name, ok, detail=""):
    global PASS, FAIL
    if ok:
        PASS += 1
        print(f"[PASS] {name}")
    else:
        FAIL += 1
        print(f"[FAIL] {name} -> {str(detail)[:500]}")


from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from tubecli.core import claude_connector as CC  # noqa: E402
from tubecli.extensions.keychain import channels as CH, crypto, routes as KR, store as KS  # noqa: E402

TMP = os.path.realpath(tempfile.mkdtemp(prefix="kc_chan_"))
crypto.init(os.path.join(TMP, "key"))
FILE = os.path.join(TMP, "keychain.json")
ST = KS.KeychainStore(FILE)
KR.set_store(ST)

PW = "Pw-not-in-links-77"
ST.create({"platform": "google", "username": "K0614159489@gmail.com", "label": "Kaew", "group": "hung", "secret": PW,
           "totp": "JBSWY3DPEHPK3PXP"})
ST.create({"platform": "google", "username": "lonely@gmail.com", "label": "Only in vault"})
ST.create({"platform": "tiktok", "username": "shop.one", "label": "Shop One"})
ST.create({"platform": "facebook", "username": "fb-login@mail.com", "label": "Nhà Sách Hưng"})

# ── máy giả: Video Manager + Android Phones ─────────────────────────────────
FAKE = {"vm": True, "bad_email": None, "phones": True}
VM_ACCOUNTS = [
    {"email": "k0614159489@gmail.com", "status": "active"},
    {"email": "k0614159489@gmail.com", "status": "expired"},            # trùng email ⇒ một
    {"email": "brand.owner@gmail.com", "status": "expired"},
]
VM_CHANNELS = {
    "k0614159489@gmail.com": [
        {"id": "UCaaa111", "title": "Thai Cooking Daily", "url": "https://www.youtube.com/channel/UCaaa111",
         "subscribers": 1200, "video_count": 40, "extra": {"custom_url": "@thaicooking"}},
        {"id": "UCbbb222", "title": "Kaew Vlog", "subscribers": 5, "extra": {"access_token": "LEAK-ME"}},
    ],
    "brand.owner@gmail.com": [{"id": "UCccc333", "title": "Brand Music", "custom_url": "brandmusic"}],
}
PHONES = [
    {"id": "ac5a797", "name": "root3", "state": "running", "accounts": [
        {"platform": "google", "account": "k0614159489@gmail.com", "signedIn": True, "chosen": False},
        {"platform": "google", "account": "brand.owner@gmail.com", "signedIn": True, "chosen": False},
        {"platform": "tiktok", "account": "@shop.one", "signedIn": True, "chosen": False}]},
    {"id": "a67c03d", "name": "Hung", "state": "stopped", "accounts": [
        {"platform": "google", "account": "k0614159489@gmail.com", "signedIn": False, "chosen": True},
        {"platform": "facebook", "account": "Nhà Sách Hưng", "signedIn": True, "chosen": False, "page": True}]},
]

app = FastAPI()
app.include_router(KR.router)


@app.get("/api/v1/video_manager/accounts")
def _vm_accounts(provider: str = "youtube"):
    if not FAKE["vm"]:
        from fastapi import HTTPException
        raise HTTPException(404, "Not Found")
    return {"success": True, "accounts": VM_ACCOUNTS}


@app.get("/api/v1/video_manager/channels")
def _vm_channels(provider: str = "youtube", email: str = ""):
    from fastapi import HTTPException
    if email == FAKE["bad_email"]:
        raise HTTPException(401, "Authentication failed. Please re-authorize.")
    return {"success": True, "channels": [dict(c, account_email=email) for c in VM_CHANNELS.get(email, [])]}


@app.get("/api/v1/android/find")
def _find(q: str = ""):
    if not FAKE["phones"]:
        from fastapi import HTTPException
        raise HTTPException(404, "Not Found")
    return {"ok": True, "query": q, "phones": PHONES}


def run(c):
    return asyncio.run(c)


def sync():
    return run(CH.sync(ST, CH.app_caller(app)))


def find(q=""):
    return CH.view(ST, q)


def acc_of(res, platform, account):
    return next((r for r in res["rows"] if r["platform"] == platform and r["account"].lower() == account.lower()), None)


# ── A ────────────────────────────────────────────────────────────────────────
check("A1 email viết thường", KS.link_key("google", " K@Gmail.com ") == "google:k@gmail.com")
check("A2 TikTok bỏ @", KS.link_key("TikTok", "@Shop.One") == "tiktok:shop.one")
check("A3 thiếu phần ⇒ rỗng", KS.link_key("", "a") == "" and KS.link_key("google", "  ") == "")
check("A4 chưa đồng bộ ⇒ stale", CH.stale(ST))

# ── B ────────────────────────────────────────────────────────────────────────
s = sync()
check("B1 tóm tắt: 2 Google, 3 kênh YouTube, 2 phone, 4 tài khoản trên phone",
      s["youtube"]["ok"] and s["youtube"]["accounts"] == 2 and s["youtube"]["channels"] == 3
      and s["phones"]["phones"] == 2 and s["phones"]["accounts"] == 4, s)
check("B2 đồng bộ xong ⇒ không stale", not CH.stale(ST))
res = find()
k = acc_of(res, "google", "k0614159489@gmail.com")
check("B3 một Google nhiều kênh", k and sorted(c["name"] for c in k["channels"]) == ["Kaew Vlog", "Thai Cooking Daily"], k)
check("B4 một tài khoản ở nhiều phone (đăng nhập + chỉ được chọn)",
      k and {(p["name"], p["signedIn"]) for p in k["phones"]} == {("root3", True), ("Hung", False)}, k)
root3 = [r for r in res["rows"] if any(p["id"] == "ac5a797" for p in r["phones"])]
check("B5 một phone giữ nhiều tài khoản (2 Google + 1 TikTok)", len(root3) == 3, [r["account"] for r in root3])
tt = acc_of(res, "tiktok", "@shop.one")
check("B6 TikTok trên phone thành kênh có URL", tt and tt["channels"][0]["url"] == "https://www.tiktok.com/@shop.one", tt)
fb = acc_of(res, "facebook", "Nhà Sách Hưng")
check("B7 Facebook trên phone thành page", fb and fb["channels"][0]["platform"] == "facebook" and fb["channels"][0]["page"], fb)
yt = next(c for c in k["channels"] if c["id"] == "UCaaa111")
check("B8 handle @ + URL + số người đăng ký", yt["handle"] == "@thaicooking" and yt["subscribers"] == 1200, yt)
brand = acc_of(res, "google", "brand.owner@gmail.com")
check("B9 custom_url không @ ⇒ thêm @; URL dựng từ id", brand["channels"][0]["handle"] == "@brandmusic"
      and brand["channels"][0]["url"].endswith("/UCccc333"), brand)
check("B10 token Page/kênh KHÔNG vào bảng", "LEAK-ME" not in json.dumps(ST.links()))

# ── C ────────────────────────────────────────────────────────────────────────
r = find("Thai Cooking Daily")
check("C1 tên kênh ⇒ đúng tài khoản + Keychain khớp", r["rows"] and r["rows"][0]["account"].lower() == "k0614159489@gmail.com"
      and r["rows"][0]["keychain"]["label"] == "Kaew" and r["rows"][0]["keychain"]["group"] == "hung", r)
r = find("@thaicooking")
check("C2 @handle", r["rows"] and r["rows"][0]["account"].lower() == "k0614159489@gmail.com", r)
check("C3 id kênh", find("UCccc333")["rows"][0]["account"] == "brand.owner@gmail.com")
r = find("shop.one")
check("C4 TikTok không @ + ghép Keychain tiktok", r["rows"][0]["platform"] == "tiktok" and r["rows"][0]["keychain"]["label"] == "Shop One", r)
r = find("Nhà Sách Hưng")
check("C5 Facebook theo nhãn Keychain", r["rows"][0]["platform"] == "facebook" and r["rows"][0]["keychain"], r)
r = find("root3")
check("C6 tên phone ⇒ mọi tài khoản trên phone", len(r["rows"]) == 3, [x["account"] for x in r["rows"]])
r = find("lonely@gmail.com")
check("C7 tài khoản chỉ có trong két vẫn ra (không kênh, không phone)", len(r["rows"]) == 1 and r["rows"][0]["keychain"]
      and not r["rows"][0]["channels"] and not r["rows"][0]["phones"], r)
r = find("vlog")
check("C8 khớp một phần", r["rows"] and r["rows"][0]["account"].lower() == "k0614159489@gmail.com", r)
r = find("Brand")
check("C9 khớp trọn xếp trước khớp phần", r["rows"][0]["account"] == "brand.owner@gmail.com", r)
check("C10 không khớp ⇒ rỗng", find("zzz-nothing")["rows"] == [])
t = CH.text(find("brand.owner@gmail.com"), "brand.owner@gmail.com")
check("C11 chữ: chưa có trong két, phone kèm device id, token hết hạn mà đọc được thì không báo", "not in the Keychain" in t
      and "could not be read" not in t and "device ac5a797" in t, t)
t = CH.text(find("zzz"), "zzz")
check("C12 chữ khi không khớp ⇒ nhắc refresh", "Nothing matches" in t and "refresh" in t, t)

# ── D ────────────────────────────────────────────────────────────────────────
FAKE["bad_email"] = "brand.owner@gmail.com"
s = sync()
brand = acc_of(find(), "google", "brand.owner@gmail.com")
check("D1 một email lỗi token ⇒ giữ kênh cũ + ghi lỗi", brand["channels"] and brand["channels"][0]["id"] == "UCccc333"
      and "401" in brand["error"] and s["youtube"]["errors"], (brand, s))
t = CH.text(find("brand.owner@gmail.com"), "brand.owner@gmail.com")
check("D1b chữ: đọc hỏng ⇒ báo cấp quyền lại, kênh là của lần đọc trước", "could not be read" in t
      and "re-authorize" in t and "Brand Music" in t, t)
FAKE["bad_email"] = None
FAKE["vm"] = False
s = sync()
k = acc_of(find(), "google", "k0614159489@gmail.com")
check("D2 Video Manager chưa cài ⇒ GIỮ kênh cũ, báo lỗi", not s["youtube"]["ok"] and len(k["channels"]) == 2
      and "not installed" in s["youtube"]["errors"][0], (s, k))
check("D3 trạng thái nguồn ghi lỗi", ST.links()["meta"]["video_manager"]["ok"] is False)
FAKE["vm"] = True
PHONES[0]["accounts"] = PHONES[0]["accounts"][:1]               # tiktok + brand rời root3
sync()
res = find()
check("D4 tài khoản rời phone ⇒ phone gỡ khỏi tài khoản đó", not acc_of(res, "tiktok", "@shop.one")
      or not acc_of(res, "tiktok", "@shop.one")["phones"], acc_of(res, "tiktok", "@shop.one"))
check("D5 TikTok rời phone nhưng có trong két ⇒ vẫn tra được", acc_of(res, "tiktok", "shop.one") is not None)

# ── E ────────────────────────────────────────────────────────────────────────
ST2 = KS.KeychainStore(FILE)
check("E1 nạp lại còn bảng liên kết", ST2.links()["links"] == ST.links()["links"])
raw = Path(FILE).read_text(encoding="utf-8")
check("E2 không bí mật dạng chữ trong tệp", PW not in raw and "JBSWY3DPEHPK3PXP" not in raw)
OLD = os.path.join(TMP, "old.json")
Path(OLD).write_text(json.dumps({"accounts": [], "groups": ["x"]}), encoding="utf-8")
ST3 = KS.KeychainStore(OLD)
check("E3 két cũ không có bảng vẫn nạp", ST3.links() == {"links": {}, "meta": {}} and ST3.groups() == {"x": 0})
try:
    ST.replace_links("nope", [])
    check("E4 nguồn lạ bị từ chối", False)
except ValueError:
    check("E4 nguồn lạ bị từ chối", True)

# ── F ────────────────────────────────────────────────────────────────────────
PHONES[0]["accounts"].append({"platform": "tiktok", "account": "@shop.one", "signedIn": True, "chosen": False})
with TestClient(app) as cl:
    j = cl.get("/api/v1/keychain/accounts").json()
    check("F1 features có «channels»", "channels" in j["features"])
    j = cl.post("/api/v1/keychain/channels/sync").json()
    check("F2 POST sync trả tóm tắt + bảng", j["ok"] and j["summary"]["phones"]["ok"] and j["rows"], j)
    j = cl.get("/api/v1/keychain/channels", params={"q": "@shop.one"}).json()
    check("F3 GET ?q= tìm TikTok", j["ok"] and j["rows"][0]["platform"] == "tiktok"
          and j["rows"][0]["phones"][0]["id"] == "ac5a797", j)
    check("F4 bảng HTTP không bí mật", PW not in json.dumps(j) and "has_secret" not in json.dumps(j))


# ── G ────────────────────────────────────────────────────────────────────────
def text(res):
    return "".join(c.get("text", "") for c in (res.get("result") or res).get("content", []))


def call(args, perms=("keychain",), level="read"):
    return run(CC.call("keychain_channels", dict(args), level, False, app=app, perms=perms, grant=7))


check("G1 mức đọc thấy keychain_channels", "keychain_channels" in [t["name"] for t in CC.list_tools("read")])
r = call({"query": "Thai Cooking Daily"}, perms=())
check("G2 không quyền «keychain» ⇒ từ chối", r["result"]["isError"], text(r))
r = call({"query": "Thai Cooking Daily"})
t = text(r)
check("G3 tìm theo tên kênh ⇒ email, phone + device id, gợi ý android_open", not r["result"]["isError"]
      and "k0614159489@gmail.com" in t.lower() and "device ac5a797" in t and "android_open" in t, t)
check("G4 không bí mật trong chữ", PW not in t and "JBSWY3DPEHPK3PXP" not in t)
VM_CHANNELS["brand.owner@gmail.com"].append({"id": "UCddd444", "title": "Brand Podcast"})
r = call({"query": "Brand Podcast"})
check("G5 chưa refresh ⇒ dữ liệu cũ (chưa có kênh mới)", "Nothing matches" in text(r), text(r))
r = call({"query": "Brand Podcast", "refresh": True})
check("G6 refresh ⇒ đồng bộ rồi tìm thấy", "Synced just now" in text(r) and "Brand Podcast" in text(r), text(r))

# ── H: kênh YouTube đọc trong APP YouTube của phone (7/12/2026) ───────────────
PHONES[0]["accounts"][0]["youtube"] = [{"name": "Thai Cooking Daily", "handle": "@ThaiCooking"}]   # trùng VM
PHONES[0]["accounts"][1]["youtube"] = [{"name": "Not Google", "handle": "@notgoogle"}]   # TikTok ⇒ bỏ qua
PHONES[0]["accounts"].append({"platform": "google", "account": "brand.owner@gmail.com", "signedIn": True,
                              "chosen": False, "youtube": [{"name": "Phone Only", "handle": "@phoneonly"}]})
PHONES.append({"id": "a452ddb", "name": "galaxy 16", "state": "running", "accounts": [
    {"platform": "google", "account": "brand.owner@gmail.com", "signedIn": True, "chosen": True,
     "youtube": [{"name": "Phone Only", "handle": "@PhoneOnly"}, {"name": "", "handle": ""}, "junk"]}]})
sync()
res = find()
k = acc_of(res, "google", "k0614159489@gmail.com")
thai = [c for c in k["channels"] if c["name"] == "Thai Cooking Daily"]
check("H1 cùng @handle (khác hoa thường) ⇒ một kênh, đi được cả hai đường", len(thai) == 1
      and thai[0]["via"] == ["video_manager", "phone"] and thai[0]["phones"] == ["ac5a797"]
      and thai[0]["id"] == "UCaaa111", thai)
b = acc_of(res, "google", "brand.owner@gmail.com")
po = [c for c in b["channels"] if c["handle"].lower() == "@phoneonly"]
check("H2 kênh chỉ có trên phone ⇒ via phone, gộp 2 phone, URL theo @handle", len(po) == 1
      and po[0]["via"] == ["phone"] and sorted(po[0]["phones"]) == ["a452ddb", "ac5a797"]
      and po[0]["url"] == "https://www.youtube.com/@phoneonly", po)
check("H3 bỏ mục rác trong danh sách kênh của phone", all(c.get("name") or c.get("handle") for c in b["channels"]))
r = find("@phoneonly")
check("H4 tìm theo @handle kênh trên phone ⇒ đúng Google", r["rows"] and r["rows"][0]["account"] == "brand.owner@gmail.com",
      r["rows"][:1])
r = call({"query": "@phoneonly"})
t = text(r)
check("H5 chữ cho agent: đăng được qua app YouTube trên phone nào", "YouTube app on" in t and "galaxy 16 (device a452ddb)" in t
      and "root3 (device ac5a797)" in t and "Video Manager API" not in t.split("Phone Only")[1].split("\n")[0], t)
r = call({"query": "Thai Cooking Daily"})
t = text(r)
check("H6 kênh đi cả hai đường ⇒ nêu cả Video Manager và app", "Video Manager API" in t and "YouTube app on root3" in t, t)
rows = find()["rows"]
check("H7 TikTok / Facebook không mang «via»", all("via" not in c for row in rows for c in row["channels"]
                                                   if c["platform"] != "youtube"))
check("H8 «youtube» của tài khoản TikTok bị bỏ qua", not find("@notgoogle")["rows"])

# ── I: nguồn hồ sơ trình duyệt ──────────────────────────────────────────────
ST.create({"platform": "google", "username": "lal.new@gmail.com", "label": "lal.new@gmail.com", "group": "ixbrowser",
           "secret": PW})
ST.create({"platform": "google", "username": "nochan.new@gmail.com", "label": "nochan.new@gmail.com", "group": "ixbrowser",
           "secret": PW})
meta_before = (ST.links().get("meta") or {}).get("video_manager", {}).get("tried_at")
r = CH.note_browser(ST, "Lal.New@gmail.com", "ix_lal_11434", [{"name": "Lal Keer", "handle": "lalkeer4660",
                                                                "id": "UCB_5zrgwzSR-nfhyGnTDdgw"}])
check("I1 ghi kênh: @ thêm vào handle, URL theo id", r["channels"] and r["channels"][0]["handle"] == "@lalkeer4660"
      and r["channels"][0]["url"].endswith("/channel/UCB_5zrgwzSR-nfhyGnTDdgw"), r)
row = find("lal.new@gmail.com")["rows"][0]
check("I2 tra theo email: kênh via browser + hồ sơ + ghép Keychain", row["channels"][0]["via"] == ["browser"]
      and row["channels"][0]["profiles"] == ["ix_lal_11434"] and row["profiles"][0]["name"] == "ix_lal_11434"
      and row["keychain"] and row["keychain"]["group"] == "ixbrowser", row)
check("I3 tra theo @handle / tên hồ sơ ra đúng email", find("@lalkeer4660")["rows"][0]["account"].lower() == "lal.new@gmail.com"
      and find("ix_lal_11434")["rows"][0]["account"].lower() == "lal.new@gmail.com")
CH.note_browser(ST, "nochan.new@gmail.com", "ix_nochan_1", [])
t = CH.text(CH.view(ST, "nochan.new@gmail.com"))
check("I4 không kênh ⇒ chữ «no YouTube channel yet» + hồ sơ đã đăng nhập", "no YouTube channel yet" in t
      and "browser profile: ix_nochan_1 — signed in" in t, t)
t = CH.text(CH.view(ST, "@lalkeer4660"))
check("I5 chữ agent: đăng được qua hồ sơ trình duyệt", "browser profile ix_lal_11434" in t, t)
check("I6 ghi browser không đổi tried_at của nguồn đồng bộ (stale vẫn tính đúng)",
      (ST.links().get("meta") or {}).get("video_manager", {}).get("tried_at") == meta_before
      and "browser" in (ST.links().get("meta") or {}))
import datetime as _dt  # noqa: E402
_lk = ST.links()
_old = (_dt.datetime.now(_dt.timezone.utc) - _dt.timedelta(hours=7)).isoformat(timespec="seconds")
for _src in ("video_manager", "phone"):
    ST._links_meta[_src]["tried_at"] = _old
check("I7 nguồn đồng bộ quá 6 h ⇒ stale dù browser vừa ghi", CH.stale(ST))
sync()
row = find("lal.new@gmail.com")["rows"][0]
check("I8 đồng bộ Video Manager/phone KHÔNG xoá dữ liệu browser", row["channels"] and row["channels"][0]["via"] == ["browser"], row)
# Hồ sơ thứ hai cùng email: giữ hồ sơ đầu; đọc lại hồ sơ đầu thấy hết kênh ⇒ kênh còn ở hồ sơ hai
CH.note_browser(ST, "lal.new@gmail.com", "ix_lal_b", [{"name": "Lal Keer", "handle": "@LalKeer4660"}])
row = find("lal.new@gmail.com")["rows"][0]
check("I9 hai hồ sơ cùng một kênh (khác hoa thường) ⇒ một kênh, hai hồ sơ", len(row["channels"]) == 1
      and row["channels"][0]["profiles"] == ["ix_lal_11434", "ix_lal_b"] and len(row["profiles"]) == 2, row)
CH.note_browser(ST, "lal.new@gmail.com", "ix_lal_11434", [])
row = find("lal.new@gmail.com")["rows"][0]
check("I10 đọc lại hồ sơ đầu không còn kênh ⇒ kênh chỉ còn ở hồ sơ hai", row["channels"][0]["profiles"] == ["ix_lal_b"], row)
# Gộp với Video Manager theo @handle
FAKE_EMAIL = "brand.owner@gmail.com"
CH.note_browser(ST, FAKE_EMAIL, "ix_brand", [{"name": "Thai Cooking Daily", "handle": "@thaicookingdaily"}])
row = find(FAKE_EMAIL)["rows"][0]
thai = [c for c in row["channels"] if (c.get("handle") or "").lower() == "@thaicookingdaily"]
check("I11 cùng @handle với Video Manager ⇒ một kênh, via gồm browser", len(thai) == 1 and "browser" in thai[0]["via"]
      and "ix_brand" in thai[0].get("profiles", []), row["channels"])
try:
    CH.note_browser(ST, "not-an-email", "p", [])
    check("I12 email sai ⇒ ValueError", False)
except ValueError:
    check("I12 email sai ⇒ ValueError", True)
with TestClient(app) as cl:
    j = cl.post("/api/v1/keychain/channels/browser", json={"email": "nochan.new@gmail.com", "profile": "ix_nochan_1",
                                                           "channels": [{"name": "New One", "handle": "@newone"}]}).json()
    check("I13 route POST /channels/browser ghi + trả kênh", j["ok"] and j["channels"][0]["handle"] == "@newone", j)
    st = cl.post("/api/v1/keychain/channels/browser", json={"email": "x", "profile": "p"}).status_code
    check("I14 route: email sai ⇒ 400", st == 400, st)
    j = cl.get("/api/v1/keychain/channels", params={"q": "@newone"}).json()
    check("I15 bảng HTTP không bí mật, có profiles", PW not in json.dumps(j) and j["rows"][0]["profiles"], j)
raw = Path(FILE).read_text(encoding="utf-8")
check("I16 tệp két vẫn không có bí mật dạng chữ", PW not in raw)

print(f"\n{PASS} passed, {FAIL} failed")
sys.exit(1 if FAIL else 0)
