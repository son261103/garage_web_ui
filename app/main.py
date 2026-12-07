"""
Garage Web UI — backend (FastAPI).

Giao diện quản trị Garage (tiếng Việt), chạy trong 1 container Docker cùng mạng
với Garage. Trình duyệt chỉ giao tiếp với backend này; backend gọi Garage Admin
API v2 (fallback v1) bằng admin token và gọi S3 API qua boto3.
"""

from __future__ import annotations

import asyncio
import io
import mimetypes
import os
import re
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx
from fastapi import FastAPI, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

# ---------------------------------------------------------------------------
# Cấu hình (đọc từ biến môi trường)
# ---------------------------------------------------------------------------
ADMIN_URL = os.environ.get("GARAGE_ADMIN_URL", "http://garage:3903").rstrip("/")
ADMIN_TOKEN = os.environ.get("GARAGE_ADMIN_TOKEN", "")
S3_ENDPOINT = os.environ.get("S3_ENDPOINT_URL", "http://garage:3900").rstrip("/")
S3_REGION = os.environ.get("S3_REGION", "garage")
S3_ACCESS_KEY_ID = os.environ.get("S3_ACCESS_KEY_ID", "")
S3_SECRET_ACCESS_KEY = os.environ.get("S3_SECRET_ACCESS_KEY", "")

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"

BUCKET_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9.\-]{1,61}[a-z0-9]$")
KEY_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._\-]{0,63}$")

IMAGE_EXTS = (".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".svg", ".avif", ".ico")
VIDEO_EXTS = (".mp4", ".webm", ".ogg", ".mov", ".m4v")
AUDIO_EXTS = (".mp3", ".wav", ".ogg", ".flac", ".aac", ".m4a")
TEXT_EXTS = (
    ".txt", ".md", ".json", ".yaml", ".yml", ".toml", ".xml", ".csv", ".tsv",
    ".log", ".ini", ".conf", ".env", ".html", ".htm", ".css", ".js", ".ts",
    ".jsx", ".tsx", ".py", ".go", ".rs", ".sh", ".sql", ".dockerfile",
)


class GarageError(Exception):
    """Lỗi trả về từ Garage Admin API."""

    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def _is_missing_endpoint(exc: GarageError) -> bool:
    if exc.status in (404, 405):
        return True
    return exc.status == 400 and "Unknown API endpoint" in (exc.message or "")


# ---------------------------------------------------------------------------
# Client gọi Garage Admin API (v2 chính, v1 dự phòng)
# ---------------------------------------------------------------------------
class GarageAdmin:
    def __init__(self, base_url: str, token: str):
        self.base_url = base_url
        self.token = token

    def _headers(self) -> dict[str, str]:
        headers = {"Accept": "application/json"}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        return headers

    async def _request(
        self, method: str, path: str, *, json: Any = None, params: dict | None = None
    ) -> Any:
        if not self.token:
            raise GarageError(
                503,
                "Chưa cấu hình GARAGE_ADMIN_TOKEN. Hãy điền token quản trị vào file .env rồi khởi động lại container admin-ui.",
            )
        url = f"{self.base_url}{path}"
        try:
            async with httpx.AsyncClient(timeout=30.0, trust_env=False) as client:
                resp = await client.request(
                    method, url, headers=self._headers(), json=json, params=params
                )
        except httpx.ConnectError:
            raise GarageError(
                503,
                f"Không kết nối được tới Garage Admin API tại {self.base_url}. Hãy kiểm tra container garage đang chạy.",
            )
        except httpx.TimeoutException:
            raise GarageError(504, "Garage Admin API phản hồi quá chậm (hết thời gian chờ 30 giây).")
        except httpx.HTTPError as exc:
            raise GarageError(502, f"Lỗi khi gọi Garage Admin API: {exc}")
        if resp.status_code >= 400:
            raise GarageError(resp.status_code, _garage_error_text(resp))
        if not resp.content:
            return {}
        try:
            return resp.json()
        except ValueError:
            return {"raw": resp.text}

    async def _call_v2_or_v1(self, v2, v1):
        try:
            return await v2(), "v2"
        except GarageError as exc:
            if _is_missing_endpoint(exc):
                return await v1(), "v1"
            raise

    # -- trạng thái / layout -------------------------------------------------
    async def health(self) -> tuple[Any, str]:
        return await self._call_v2_or_v1(
            lambda: self._request("GET", "/v2/GetClusterHealth"),
            lambda: self._request("GET", "/v1/health"),
        )

    async def status(self) -> tuple[Any, str]:
        return await self._call_v2_or_v1(
            lambda: self._request("GET", "/v2/GetClusterStatus"),
            lambda: self._request("GET", "/v1/status"),
        )

    async def layout(self) -> tuple[Any, str]:
        return await self._call_v2_or_v1(
            lambda: self._request("GET", "/v2/GetClusterLayout"),
            lambda: self._request("GET", "/v1/layout"),
        )

    # -- bucket ---------------------------------------------------------------
    async def _enrich_buckets(self, items: list[dict]) -> list[dict]:
        async def fetch_one(item: dict) -> dict:
            bid = item.get("id") or item.get("bucketId")
            if not bid:
                return item
            try:
                info, _ = await self.bucket_info(bucket_id=bid)
                return info
            except GarageError:
                return item

        if not items:
            return []
        return list(await asyncio.gather(*(fetch_one(i) for i in items)))

    async def list_buckets(self) -> tuple[list[dict], str]:
        async def v2():
            data = await self._request("GET", "/v2/ListBuckets")
            return await self._enrich_buckets(_as_list(data))

        async def v1():
            data = await self._request("GET", "/v1/bucket", params={"list": ""})
            return await self._enrich_buckets(_as_list(data))

        return await self._call_v2_or_v1(v2, v1)

    async def bucket_info(
        self, *, bucket_id: str | None = None, alias: str | None = None
    ) -> tuple[dict, str]:
        params: dict[str, str] = {}
        if bucket_id:
            params["id"] = bucket_id
        if alias:
            params["globalAlias"] = alias

        async def v2():
            return await self._request("GET", "/v2/GetBucketInfo", params=params)

        async def v1():
            return await self._request("GET", "/v1/bucket", params=params)

        return await self._call_v2_or_v1(v2, v1)

    async def create_bucket(self, name: str) -> tuple[dict, str]:
        async def v2():
            return await self._request("POST", "/v2/CreateBucket", json={"globalAlias": name})

        async def v1():
            return await self._request("POST", "/v1/bucket", json={"globalAlias": name})

        return await self._call_v2_or_v1(v2, v1)

    async def update_bucket(self, bucket_id: str, body: dict) -> tuple[dict, str]:
        async def v2():
            return await self._request("POST", "/v2/UpdateBucket", params={"id": bucket_id}, json=body)

        async def v1():
            return await self._request("PUT", "/v1/bucket", params={"id": bucket_id}, json=body)

        return await self._call_v2_or_v1(v2, v1)

    async def add_bucket_alias(self, bucket_id: str, alias: str) -> tuple[dict, str]:
        async def v2():
            return await self._request(
                "POST", "/v2/AddBucketAlias", json={"bucketId": bucket_id, "globalAlias": alias}
            )

        async def v1():
            return await self._request(
                "PUT", "/v1/bucket/alias/global", params={"id": bucket_id, "alias": alias}
            )

        return await self._call_v2_or_v1(v2, v1)

    async def remove_bucket_alias(self, bucket_id: str, alias: str) -> tuple[dict, str]:
        async def v2():
            return await self._request(
                "POST", "/v2/RemoveBucketAlias", json={"bucketId": bucket_id, "globalAlias": alias}
            )

        async def v1():
            return await self._request(
                "DELETE", "/v1/bucket/alias/global", params={"id": bucket_id, "alias": alias}
            )

        return await self._call_v2_or_v1(v2, v1)

    async def delete_bucket(self, bucket_id: str) -> tuple[Any, str]:
        async def v2():
            return await self._request("POST", "/v2/DeleteBucket", params={"id": bucket_id})

        async def v1():
            return await self._request("DELETE", "/v1/bucket", params={"id": bucket_id})

        return await self._call_v2_or_v1(v2, v1)

    # -- key ------------------------------------------------------------------
    async def _enrich_keys(self, items: list[dict]) -> list[dict]:
        async def fetch_one(item: dict) -> dict:
            kid = item.get("id") or item.get("accessKeyId")
            if not kid:
                return item
            try:
                info, _ = await self.key_info(kid)
                return info
            except GarageError:
                return item

        if not items:
            return []
        return list(await asyncio.gather(*(fetch_one(i) for i in items)))

    async def list_keys(self) -> tuple[list[dict], str]:
        async def v2():
            data = await self._request("GET", "/v2/ListKeys")
            return await self._enrich_keys(_as_list(data))

        async def v1():
            data = await self._request("GET", "/v1/key", params={"list": ""})
            return await self._enrich_keys(_as_list(data))

        return await self._call_v2_or_v1(v2, v1)

    async def key_info(self, key_id: str, *, show_secret: bool = False) -> tuple[dict, str]:
        async def v2():
            return await self._request(
                "GET",
                "/v2/GetKeyInfo",
                params={"id": key_id, "showSecretKey": "true" if show_secret else "false"},
            )

        async def v1():
            params = {"id": key_id}
            if show_secret:
                params["showSecretKey"] = "true"
            return await self._request("GET", "/v1/key", params=params)

        return await self._call_v2_or_v1(v2, v1)

    async def get_key_secret(self, key_id: str) -> str:
        try:
            data, _ = await self.key_info(key_id, show_secret=True)
            return (data if isinstance(data, dict) else {}).get("secretAccessKey") or ""
        except GarageError:
            return ""

    async def create_key(self, name: str) -> tuple[dict, str]:
        async def v2():
            return await self._request("POST", "/v2/CreateKey", json={"name": name})

        async def v1():
            return await self._request("POST", "/v1/key", json={"name": name})

        return await self._call_v2_or_v1(v2, v1)

    async def update_key(
        self,
        key_id: str,
        *,
        name: str | None = None,
        can_create_bucket: bool | None = None,
    ) -> tuple[dict, str]:
        body: dict[str, Any] = {}
        if name is not None:
            body["name"] = name
        if can_create_bucket is True:
            body["allow"] = {"createBucket": True}
        elif can_create_bucket is False:
            body["deny"] = {"createBucket": True}

        async def v2():
            return await self._request("POST", "/v2/UpdateKey", params={"id": key_id}, json=body)

        async def v1():
            return await self._request("POST", "/v1/key", params={"id": key_id}, json=body)

        return await self._call_v2_or_v1(v2, v1)

    async def delete_key(self, key_id: str) -> tuple[Any, str]:
        async def v2():
            return await self._request("POST", "/v2/DeleteKey", params={"id": key_id})

        async def v1():
            return await self._request("DELETE", "/v1/key", params={"id": key_id})

        return await self._call_v2_or_v1(v2, v1)

    async def set_bucket_permissions(
        self, bucket_id: str, key_id: str, *, read: bool, write: bool, owner: bool
    ) -> dict:
        info, _ = await self.bucket_info(bucket_id=bucket_id)
        current = {"read": False, "write": False, "owner": False}
        for entry in info.get("keys") or []:
            if entry.get("accessKeyId") == key_id:
                perms = entry.get("permissions") or {}
                current = {
                    "read": bool(perms.get("read")),
                    "write": bool(perms.get("write")),
                    "owner": bool(perms.get("owner")),
                }
        wanted = {"read": read, "write": write, "owner": owner}
        to_allow = {k: True for k, v in wanted.items() if v and not current[k]}
        to_deny = {k: True for k, v in wanted.items() if not v and current[k]}
        result: dict = {}
        if to_allow:
            result = await self._allow_or_deny("AllowBucketKey", bucket_id, key_id, to_allow)
        if to_deny:
            result = await self._allow_or_deny("DenyBucketKey", bucket_id, key_id, to_deny)
        if not to_allow and not to_deny:
            return info
        return result

    async def _allow_or_deny(
        self, op: str, bucket_id: str, key_id: str, permissions: dict
    ) -> dict:
        body = {"bucketId": bucket_id, "accessKeyId": key_id, "permissions": permissions}

        async def v2():
            return await self._request("POST", f"/v2/{op}", json=body)

        async def v1():
            endpoint = "allow" if op == "AllowBucketKey" else "deny"
            return await self._request("POST", f"/v1/bucket/{endpoint}", json=body)

        data, _ = await self._call_v2_or_v1(v2, v1)
        return data


def _translate_garage_msg(text: str, status_code: int) -> str:
    lower = text.lower()
    if "bucket is not empty" in lower or "not empty" in lower:
        return "Bucket chưa rỗng nên không thể xóa. Hãy xóa hết file trong bucket trước."
    if "already exists" in lower or "alias already exists" in lower:
        return "Tên này đã tồn tại. Hãy chọn tên khác."
    if "not found" in lower or "no such" in lower:
        return "Không tìm thấy tài nguyên yêu cầu (có thể đã bị xóa)."
    if "invalid" in lower and "alias" in lower:
        return "Tên bucket không hợp lệ theo chuẩn S3 (chỉ chữ thường, số, dấu - và dấu .)."
    if not text:
        return f"Garage trả về lỗi HTTP {status_code}."
    return text


def _garage_error_text(resp: httpx.Response) -> str:
    try:
        data = resp.json()
    except ValueError:
        data = None
    if isinstance(data, dict):
        for key in ("message", "error", "detail"):
            if data.get(key):
                return _translate_garage_msg(str(data[key]), resp.status_code)
        return _translate_garage_msg(str(data), resp.status_code)
    return _translate_garage_msg((resp.text or "").strip(), resp.status_code)


def _as_list(data: Any) -> list[dict]:
    if isinstance(data, list):
        return [x for x in data if isinstance(x, dict)]
    if isinstance(data, dict):
        for key in ("buckets", "keys", "items", "results"):
            if isinstance(data.get(key), list):
                return [x for x in data[key] if isinstance(x, dict)]
        return [data]
    return []


# ---------------------------------------------------------------------------
# Chuẩn hóa dữ liệu Garage v2 / v1
# ---------------------------------------------------------------------------
def _num(value: Any, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def normalize_node(node: dict) -> dict:
    role = node.get("role") or {}
    if not isinstance(role, dict):
        role = {}
    capacity = node.get("capacity", role.get("capacity"))
    zone = node.get("zone", role.get("zone"))

    data_part = node.get("dataPartition") or {}
    meta_part = node.get("metadataPartition") or {}
    data_avail = (
        data_part.get("available")
        if isinstance(data_part, dict) and data_part.get("available") is not None
        else (node.get("dataAvail") or node.get("dataAvailable") or 0)
    )
    data_total = (
        data_part.get("total")
        if isinstance(data_part, dict) and data_part.get("total") is not None
        else 0
    )
    meta_avail = (
        meta_part.get("available")
        if isinstance(meta_part, dict) and meta_part.get("available") is not None
        else 0
    )
    meta_total = (
        meta_part.get("total")
        if isinstance(meta_part, dict) and meta_part.get("total") is not None
        else 0
    )

    return {
        "id": node.get("id") or node.get("nodeId") or node.get("node") or "",
        "hostname": node.get("hostname") or node.get("host") or "",
        "addr": node.get("addr") or node.get("address") or "",
        "version": node.get("garageVersion") or node.get("version") or "",
        "zone": zone or "",
        "capacity": _num(capacity),
        "dataAvail": _num(data_avail),
        "dataTotal": _num(data_total),
        "metaAvail": _num(meta_avail),
        "metaTotal": _num(meta_total),
        "draining": bool(node.get("draining")),
        "lastSeenSecsAgo": node.get("lastSeenSecsAgo"),
        "isUp": bool(node.get("isUp", node.get("connected", node.get("isConnected", True)))),
        "tags": node.get("tags") or role.get("tags") or [],
    }


def normalize_status(raw: Any) -> dict:
    if not isinstance(raw, dict):
        raw = {}
    nodes_raw = raw.get("nodes") or []
    if isinstance(nodes_raw, dict):
        nodes_raw = list(nodes_raw.values())
    nodes = [normalize_node(n) for n in nodes_raw if isinstance(n, dict)]
    layout = raw.get("layout") or {}
    if not isinstance(layout, dict):
        layout = {}
    return {
        "node": raw.get("node") or (nodes[0]["id"] if nodes else ""),
        "garageVersion": raw.get("garageVersion") or raw.get("version") or (nodes[0]["version"] if nodes else ""),
        "nodes": nodes,
        "layoutVersion": _num(layout.get("version", raw.get("layoutVersion"))),
        "layout": layout,
        "stagedLayout": raw.get("stagedLayout") or raw.get("staged") or {},
    }


def normalize_bucket(raw: dict) -> dict:
    aliases = raw.get("globalAliases") or []
    if isinstance(aliases, str):
        aliases = [aliases]
    name = aliases[0] if aliases else (raw.get("globalAlias") or raw.get("id") or "")
    quotas = raw.get("quotas") or {}
    website_cfg = raw.get("websiteConfig") or {}
    keys = []
    for entry in raw.get("keys") or []:
        if not isinstance(entry, dict):
            continue
        perms = entry.get("permissions") or {}
        if not (perms.get("read") or perms.get("write") or perms.get("owner")):
            continue
        keys.append(
            {
                "accessKeyId": entry.get("accessKeyId") or entry.get("id") or "",
                "name": entry.get("name") or "",
                "permissions": {
                    "read": bool(perms.get("read")),
                    "write": bool(perms.get("write")),
                    "owner": bool(perms.get("owner")),
                },
            }
        )
    return {
        "id": raw.get("id") or "",
        "name": name,
        "globalAliases": aliases,
        "objects": _num(raw.get("objects")),
        "bytes": _num(raw.get("bytes")),
        "created": raw.get("created") or "",
        "websiteAccess": bool(raw.get("websiteAccess")),
        "websiteConfig": {
            "indexDocument": website_cfg.get("indexDocument") or "index.html",
            "errorDocument": website_cfg.get("errorDocument") or "",
        }
        if isinstance(website_cfg, dict) and website_cfg
        else {"indexDocument": "index.html", "errorDocument": ""},
        "quotas": {
            "maxSize": quotas.get("maxSize"),
            "maxObjects": quotas.get("maxObjects"),
        },
        "keys": keys,
        "unfinishedUploads": _num(raw.get("unfinishedUploads")),
        "unfinishedMultipartUploads": _num(raw.get("unfinishedMultipartUploads")),
        "unfinishedMultipartUploadBytes": _num(raw.get("unfinishedMultipartUploadBytes")),
    }


def normalize_key(raw: dict) -> dict:
    buckets = []
    for entry in raw.get("buckets") or []:
        if isinstance(entry, dict):
            perms = entry.get("permissions") or {}
            if not (perms.get("read") or perms.get("write") or perms.get("owner")):
                continue
            g_aliases = entry.get("globalAliases") or []
            buckets.append(
                {
                    "bucketId": entry.get("bucketId") or entry.get("id") or "",
                    "bucketName": g_aliases[0] if g_aliases else (entry.get("id") or ""),
                    "globalAliases": g_aliases,
                    "permissions": {
                        "read": bool(perms.get("read")),
                        "write": bool(perms.get("write")),
                        "owner": bool(perms.get("owner")),
                    },
                }
            )
        elif isinstance(entry, str):
            buckets.append(
                {
                    "bucketId": entry,
                    "bucketName": entry,
                    "globalAliases": [],
                    "permissions": {"read": False, "write": False, "owner": False},
                }
            )
    key_perms = raw.get("permissions") or {}
    can_create = bool(
        key_perms.get("createBucket") if isinstance(key_perms, dict) else raw.get("canCreateBucket")
    )
    return {
        "id": raw.get("accessKeyId") or raw.get("id") or "",
        "name": raw.get("name") or "",
        "secretAccessKey": raw.get("secretAccessKey") or "",
        "created": raw.get("created") or "",
        "expiration": raw.get("expiration"),
        "expired": bool(raw.get("expired")),
        "canCreateBucket": can_create,
        "buckets": buckets,
    }


# ---------------------------------------------------------------------------
# S3 (boto3) — tự chọn key thông minh theo bucket
# ---------------------------------------------------------------------------
_selected_key_id: str | None = None
_secret_cache: dict[str, str] = {}
_s3_clients: dict[str, Any] = {}


def _key_perms_for_bucket(key: dict, bucket_id: str | None) -> dict[str, bool]:
    if not bucket_id:
        return {"read": False, "write": False, "owner": False}
    for b in key.get("buckets") or []:
        if b.get("bucketId") == bucket_id:
            p = b.get("permissions") or {}
            return {
                "read": bool(p.get("read")),
                "write": bool(p.get("write")),
                "owner": bool(p.get("owner")),
            }
    return {"read": False, "write": False, "owner": False}


async def resolve_s3_credentials(
    bucket_name: str | None = None,
    keys: list[dict] | None = None,
    buckets_norm: list[dict] | None = None,
) -> dict | None:
    """Phân giải key S3 thông minh:
    1. Biến môi trường S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY nếu có.
    2. Key người dùng chọn cố định (_selected_key_id) nếu có.
    3. Chế độ tự động (mặc định): ưu tiên key có quyền read+write trên bucket đang mở,
       sau đó key có quyền read trên bucket đang mở, rồi app-key, rồi key đầu tiên.
    """
    if S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY:
        return {
            "source": "env",
            "keyId": S3_ACCESS_KEY_ID,
            "keyName": "(biến môi trường)",
            "accessKeyId": S3_ACCESS_KEY_ID,
            "secret": S3_SECRET_ACCESS_KEY,
            "bucketId": None,
            "bucketPermissions": {"read": True, "write": True, "owner": False},
        }

    if keys is None:
        try:
            raw_keys, _ = await admin.list_keys()
        except GarageError:
            return None
        keys = [normalize_key(k) for k in raw_keys]

    bucket_id = None
    if bucket_name:
        if buckets_norm is None:
            try:
                raw_buckets, _ = await admin.list_buckets()
                buckets_norm = [normalize_bucket(b) for b in raw_buckets]
            except GarageError:
                buckets_norm = []
        for nb in buckets_norm:
            if nb["name"] == bucket_name or bucket_name in (nb.get("globalAliases") or []):
                bucket_id = nb["id"]
                break

    candidates: list[tuple[str, dict]] = []
    if _selected_key_id:
        sel = next((k for k in keys if k["id"] == _selected_key_id), None)
        if sel:
            candidates.append(("selected", sel))

    if bucket_id:
        # Ưu tiên key có đủ read + write trên đúng bucket đang mở
        rw_keys = [
            k for k in keys
            if (p := _key_perms_for_bucket(k, bucket_id)) and p["read"] and p["write"]
        ]
        # Ưu tiên app-key nếu nó cũng nằm trong nhóm đủ quyền
        rw_keys.sort(key=lambda k: (0 if k["name"] == "app-key" else 1, k["name"]))
        for k in rw_keys:
            candidates.append(("auto", k))

        r_keys = [
            k for k in keys
            if (p := _key_perms_for_bucket(k, bucket_id)) and (p["read"] or p["write"] or p["owner"])
        ]
        for k in r_keys:
            candidates.append(("auto", k))

    app_key = next((k for k in keys if k["name"] == "app-key"), None)
    if app_key:
        candidates.append(("auto", app_key))
    for k in keys:
        candidates.append(("auto", k))

    seen: set[str] = set()
    for source, k in candidates:
        kid = k["id"]
        if not kid or kid in seen:
            continue
        seen.add(kid)
        secret = _secret_cache.get(kid)
        if not secret:
            secret = await admin.get_key_secret(kid)
            if secret:
                _secret_cache[kid] = secret
        if secret:
            return {
                "source": source,
                "keyId": kid,
                "keyName": k["name"] or kid,
                "accessKeyId": kid,
                "secret": secret,
                "bucketId": bucket_id,
                "bucketPermissions": _key_perms_for_bucket(k, bucket_id),
            }
    return None


async def get_s3_client(bucket_name: str | None = None):
    creds = await resolve_s3_credentials(bucket_name)
    if not creds:
        return None, {
            "configured": False,
            "source": "none",
            "keyId": "",
            "keyName": "",
            "bucketId": None,
            "bucketPermissions": {"read": False, "write": False, "owner": False},
        }
    cache_key = creds["accessKeyId"]
    client = _s3_clients.get(cache_key)
    if client is None:
        import boto3
        from botocore.config import Config

        client = boto3.client(
            "s3",
            endpoint_url=S3_ENDPOINT,
            region_name=S3_REGION,
            aws_access_key_id=creds["accessKeyId"],
            aws_secret_access_key=creds["secret"],
            config=Config(signature_version="s3v4", s3={"addressing_style": "path"}),
        )
        _s3_clients[cache_key] = client
    return client, {
        "configured": True,
        "source": creds["source"],
        "keyId": creds["keyId"],
        "keyName": creds["keyName"],
        "bucketId": creds.get("bucketId"),
        "bucketPermissions": creds.get("bucketPermissions") or {"read": False, "write": False, "owner": False},
    }


def s3_not_configured_error() -> HTTPException:
    return HTTPException(
        status_code=503,
        detail="Chưa có key S3 nào. Hãy tạo 1 key ở tab Khóa & quyền rồi gán quyền cho bucket.",
    )


def _s3_error_to_http(exc: Exception) -> HTTPException:
    msg = str(exc)
    if "NoSuchBucket" in msg or "does not exist" in msg.lower():
        return HTTPException(status_code=404, detail="Không tìm thấy bucket này (có thể đã bị xóa).")
    if "NoSuchKey" in msg:
        return HTTPException(status_code=404, detail="Không tìm thấy file này.")
    if "AccessDenied" in msg or "Forbidden" in msg or "SignatureDoesNotMatch" in msg:
        return HTTPException(
            status_code=403,
            detail="Key S3 đang chọn chưa có quyền thực hiện thao tác này trên bucket. Hãy cấp quyền Đọc/Ghi cho key.",
        )
    if "InvalidAccessKeyId" in msg:
        return HTTPException(status_code=403, detail="Key S3 không hợp lệ hoặc đã bị xóa.")
    return HTTPException(status_code=502, detail=f"Lỗi khi gọi S3: {msg}")


# ---------------------------------------------------------------------------
# FastAPI
# ---------------------------------------------------------------------------
app = FastAPI(title="Garage Web UI", version="2.0.0", docs_url="/api/docs", redoc_url=None)
admin = GarageAdmin(ADMIN_URL, ADMIN_TOKEN)


@app.exception_handler(GarageError)
async def garage_error_handler(request: Request, exc: GarageError):
    return JSONResponse(status_code=exc.status, content={"detail": exc.message})


@app.get("/api/health")
async def api_health():
    try:
        health, api_version = await admin.health()
    except GarageError as exc:
        return {
            "ok": False,
            "garage": {"connected": False, "error": exc.message},
            "s3Configured": bool(S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY),
        }
    status = health if isinstance(health, dict) else {}
    s3_ok = bool(S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY)
    if not s3_ok:
        try:
            s3_ok = (await resolve_s3_credentials()) is not None
        except Exception:  # noqa: BLE001
            s3_ok = False
    return {
        "ok": True,
        "garage": {
            "connected": True,
            "apiVersion": api_version,
            "health": status.get("status", "healthy"),
            "storageNodesUp": status.get("storageNodesUp"),
            "partitionsQuorum": status.get("partitionsQuorum"),
            "partitions": status.get("partitions"),
        },
        "s3Configured": s3_ok,
    }


async def _s3_configured_flag() -> bool:
    if S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY:
        return True
    try:
        return (await resolve_s3_credentials()) is not None
    except Exception:  # noqa: BLE001
        return False


@app.get("/api/config")
async def api_config(request: Request):
    host = request.url.hostname or "100.85.120.39"
    public_s3 = f"http://{host}:3900"
    return {
        "s3Configured": await _s3_configured_flag(),
        "s3Endpoint": S3_ENDPOINT,
        "s3PublicEndpoint": public_s3,
        "region": S3_REGION,
        "adminConfigured": bool(ADMIN_TOKEN),
        "adminUrl": ADMIN_URL,
    }


@app.get("/api/s3-key")
async def api_s3_key(bucket: str = Query("")):
    try:
        (raw_keys, _), (raw_buckets, _) = await asyncio.gather(
            admin.list_keys(),
            admin.list_buckets(),
        )
    except GarageError as exc:
        return {
            "configured": False,
            "source": "none",
            "selectedKeyId": _selected_key_id,
            "keyId": "",
            "keyName": "",
            "bucketId": None,
            "bucketPermissions": {"read": False, "write": False, "owner": False},
            "keys": [],
            "error": exc.message,
        }

    norm_keys = [normalize_key(k) for k in raw_keys]
    norm_buckets = [normalize_bucket(b) for b in raw_buckets]

    bucket_id = None
    if bucket:
        for nb in norm_buckets:
            if nb["name"] == bucket or bucket in (nb.get("globalAliases") or []):
                bucket_id = nb["id"]
                break

    key_list = [
        {
            "id": k["id"],
            "name": k["name"] or k["id"],
            "bucketPermissions": _key_perms_for_bucket(k, bucket_id),
        }
        for k in norm_keys
    ]

    creds = await resolve_s3_credentials(
        bucket_name=bucket or None, keys=norm_keys, buckets_norm=norm_buckets
    )
    if not creds:
        return {
            "configured": False,
            "source": "none",
            "selectedKeyId": _selected_key_id,
            "keyId": "",
            "keyName": "",
            "bucketId": bucket_id,
            "bucketPermissions": {"read": False, "write": False, "owner": False},
            "keys": key_list,
        }
    return {
        "configured": True,
        "source": creds["source"],
        "selectedKeyId": _selected_key_id,
        "keyId": creds["keyId"],
        "keyName": creds["keyName"],
        "bucketId": bucket_id,
        "bucketPermissions": creds.get("bucketPermissions") or {"read": False, "write": False, "owner": False},
        "keys": key_list,
    }


@app.post("/api/s3-key")
async def api_select_s3_key(payload: dict):
    global _selected_key_id
    key_id = (payload.get("keyId") or "").strip() or None
    bucket = (payload.get("bucket") or "").strip()
    if key_id is None or key_id == "auto":
        _selected_key_id = None
        return await api_s3_key(bucket=bucket)
    try:
        raw_keys, _ = await admin.list_keys()
    except GarageError as exc:
        raise HTTPException(status_code=503, detail=exc.message)
    norm = [normalize_key(k) for k in raw_keys]
    if not any(k["id"] == key_id for k in norm):
        raise HTTPException(status_code=400, detail="Không tìm thấy key này (có thể đã bị xóa).")
    _selected_key_id = key_id
    return await api_s3_key(bucket=bucket)


@app.get("/api/status")
async def api_status():
    (health, health_api), (raw_status, status_api), (buckets, _), (keys, _) = await asyncio.gather(
        admin.health(),
        admin.status(),
        admin.list_buckets(),
        admin.list_keys(),
    )
    status = normalize_status(raw_status)
    try:
        raw_layout, _ = await admin.layout()
    except GarageError:
        raw_layout = {}

    norm_buckets = [normalize_bucket(b) for b in buckets]
    norm_keys = [normalize_key(k) for k in keys]
    total_objects = sum(b["objects"] for b in norm_buckets)
    total_bytes = sum(b["bytes"] for b in norm_buckets)
    total_capacity = sum(n["capacity"] for n in status["nodes"])
    total_disk_avail = sum(n["dataAvail"] for n in status["nodes"])
    total_disk_size = sum(n["dataTotal"] for n in status["nodes"])
    has_granted = any(len(b["keys"]) > 0 for b in norm_buckets)
    health_status = health.get("status", "healthy") if isinstance(health, dict) else "healthy"

    return {
        "health": health if isinstance(health, dict) else {},
        "healthStatus": health_status,
        "apiVersion": status_api,
        "healthApiVersion": health_api,
        "nodes": status["nodes"],
        "garageVersion": status["garageVersion"],
        "layoutVersion": status["layoutVersion"],
        "layout": raw_layout if isinstance(raw_layout, dict) else {},
        "totals": {
            "buckets": len(norm_buckets),
            "keys": len(norm_keys),
            "objects": total_objects,
            "bytes": total_bytes,
            "capacity": total_capacity,
            "diskAvailable": total_disk_avail,
            "diskTotal": total_disk_size,
            "hasGrantedPermissions": has_granted,
        },
    }


@app.get("/api/layout")
async def api_layout():
    raw, api_version = await admin.layout()
    return {"apiVersion": api_version, "layout": raw if isinstance(raw, dict) else {}}


# ---------------------------------------------------------------------------
# Buckets
# ---------------------------------------------------------------------------
@app.get("/api/buckets")
async def api_list_buckets():
    buckets, api_version = await admin.list_buckets()
    norm = [normalize_bucket(b) for b in buckets]
    norm.sort(key=lambda b: b["name"])
    return {"apiVersion": api_version, "buckets": norm}


@app.post("/api/buckets")
async def api_create_bucket(payload: dict):
    name = (payload.get("name") or "").strip().lower()
    if not BUCKET_NAME_RE.match(name or ""):
        raise HTTPException(
            status_code=400,
            detail="Tên bucket không hợp lệ: 3–63 ký tự, chỉ chữ thường, số, dấu - và dấu ., bắt đầu/kết thúc bằng chữ hoặc số.",
        )
    if name in ("localhost",):
        raise HTTPException(status_code=400, detail="Tên bucket này không được phép dùng.")

    data, _ = await admin.create_bucket(name)
    created = normalize_bucket(data if isinstance(data, dict) else {})
    bucket_id = created["id"]

    # Cấu hình hạn mức nếu có gửi kèm lúc tạo
    quotas = payload.get("quotas")
    if bucket_id and isinstance(quotas, dict) and (quotas.get("maxSize") is not None or quotas.get("maxObjects") is not None):
        q_body: dict[str, Any] = {
            "quotas": {
                "maxSize": int(quotas["maxSize"]) if quotas.get("maxSize") else None,
                "maxObjects": int(quotas["maxObjects"]) if quotas.get("maxObjects") else None,
            }
        }
        try:
            updated, _ = await admin.update_bucket(bucket_id, q_body)
            created = normalize_bucket(updated if isinstance(updated, dict) else {})
        except GarageError:
            pass

    # Gán quyền ngay cho các key được chọn lúc tạo bucket
    grants = payload.get("keyGrants") or []
    if bucket_id and isinstance(grants, list):
        for g in grants:
            if not isinstance(g, dict):
                continue
            kid = (g.get("accessKeyId") or "").strip()
            r, w, o = bool(g.get("read")), bool(g.get("write")), bool(g.get("owner"))
            if kid and (r or w or o):
                try:
                    updated = await admin.set_bucket_permissions(bucket_id, kid, read=r, write=w, owner=o)
                    created = normalize_bucket(updated if isinstance(updated, dict) else {})
                except GarageError:
                    pass

    return created


@app.get("/api/buckets/{bucket_id}")
async def api_bucket_info(bucket_id: str):
    data, _ = await admin.bucket_info(bucket_id=bucket_id)
    return normalize_bucket(data if isinstance(data, dict) else {})


@app.patch("/api/buckets/{bucket_id}")
async def api_update_bucket(bucket_id: str, payload: dict):
    body: dict[str, Any] = {}
    if "quotas" in payload and isinstance(payload["quotas"], dict):
        q = payload["quotas"]
        max_size = q.get("maxSize")
        max_objects = q.get("maxObjects")
        body["quotas"] = {
            "maxSize": int(max_size) if max_size not in (None, "", 0) else None,
            "maxObjects": int(max_objects) if max_objects not in (None, "", 0) else None,
        }
    if "websiteAccess" in payload and isinstance(payload["websiteAccess"], dict):
        ws = payload["websiteAccess"]
        enabled = bool(ws.get("enabled"))
        if enabled:
            ws_body: dict[str, Any] = {
                "enabled": True,
                "indexDocument": (ws.get("indexDocument") or "index.html").strip() or "index.html",
            }
            err_doc = (ws.get("errorDocument") or "").strip()
            if err_doc:
                ws_body["errorDocument"] = err_doc
            body["websiteAccess"] = ws_body
        else:
            body["websiteAccess"] = {"enabled": False}
    if not body:
        raise HTTPException(status_code=400, detail="Không có thay đổi nào để cập nhật.")
    data, _ = await admin.update_bucket(bucket_id, body)
    return normalize_bucket(data if isinstance(data, dict) else {})


@app.post("/api/buckets/{bucket_id}/aliases")
async def api_add_bucket_alias(bucket_id: str, payload: dict):
    alias = (payload.get("alias") or "").strip().lower()
    if not BUCKET_NAME_RE.match(alias):
        raise HTTPException(
            status_code=400,
            detail="Alias không hợp lệ: 3–63 ký tự, chỉ chữ thường, số, dấu - và dấu ..",
        )
    data, _ = await admin.add_bucket_alias(bucket_id, alias)
    return normalize_bucket(data if isinstance(data, dict) else {})


@app.delete("/api/buckets/{bucket_id}/aliases/{alias}")
async def api_remove_bucket_alias(bucket_id: str, alias: str):
    data, _ = await admin.remove_bucket_alias(bucket_id, alias)
    return normalize_bucket(data if isinstance(data, dict) else {})


@app.delete("/api/buckets/{bucket_id}")
async def api_delete_bucket(bucket_id: str):
    await admin.delete_bucket(bucket_id)
    return {"ok": True, "message": "Đã xóa bucket."}


@app.post("/api/buckets/{bucket_id}/permissions")
async def api_bucket_permissions(bucket_id: str, payload: dict):
    key_id = (payload.get("accessKeyId") or "").strip()
    if not key_id:
        raise HTTPException(status_code=400, detail="Thiếu Key ID để gán quyền.")
    result = await admin.set_bucket_permissions(
        bucket_id,
        key_id,
        read=bool(payload.get("read")),
        write=bool(payload.get("write")),
        owner=bool(payload.get("owner")),
    )
    return normalize_bucket(result if isinstance(result, dict) else {})


# ---------------------------------------------------------------------------
# Keys
# ---------------------------------------------------------------------------
@app.get("/api/keys")
async def api_list_keys():
    keys, api_version = await admin.list_keys()
    norm = [normalize_key(k) for k in keys]
    norm.sort(key=lambda k: (k["name"] or k["id"]).lower())
    return {"apiVersion": api_version, "keys": norm}


@app.post("/api/keys")
async def api_create_key(payload: dict):
    name = (payload.get("name") or "").strip()
    if not KEY_NAME_RE.match(name or ""):
        raise HTTPException(
            status_code=400,
            detail="Tên key không hợp lệ: 1–64 ký tự, gồm chữ, số, dấu ., _, -, bắt đầu bằng chữ hoặc số.",
        )
    data, _ = await admin.create_key(name)
    created = normalize_key(data if isinstance(data, dict) else {})
    secret = created.get("secretAccessKey") or data.get("secretAccessKey") or data.get("secretKey") or ""
    key_id = created["id"]

    # Bật quyền tạo bucket nếu người dùng chọn
    if key_id and payload.get("canCreateBucket"):
        try:
            updated, _ = await admin.update_key(key_id, can_create_bucket=True)
            created = normalize_key(updated if isinstance(updated, dict) else {})
        except GarageError:
            pass

    # Gán quyền ngay cho các bucket được chọn lúc tạo key
    grants = payload.get("bucketGrants") or []
    if key_id and isinstance(grants, list):
        for g in grants:
            if not isinstance(g, dict):
                continue
            bid = (g.get("bucketId") or "").strip()
            r, w, o = bool(g.get("read")), bool(g.get("write")), bool(g.get("owner"))
            if bid and (r or w or o):
                try:
                    await admin.set_bucket_permissions(bid, key_id, read=r, write=w, owner=o)
                except GarageError:
                    pass
        try:
            refreshed, _ = await admin.key_info(key_id)
            created = normalize_key(refreshed if isinstance(refreshed, dict) else {})
        except GarageError:
            pass

    created["secretAccessKey"] = secret
    if key_id and secret:
        _secret_cache[key_id] = secret
    return created


@app.get("/api/keys/{key_id}")
async def api_key_info(key_id: str):
    data, _ = await admin.key_info(key_id)
    return normalize_key(data if isinstance(data, dict) else {})


@app.get("/api/keys/{key_id}/secret")
async def api_key_secret(key_id: str):
    data, _ = await admin.key_info(key_id, show_secret=True)
    norm = normalize_key(data if isinstance(data, dict) else {})
    secret = norm.get("secretAccessKey") or (data.get("secretAccessKey") if isinstance(data, dict) else "") or ""
    if not secret:
        raise HTTPException(status_code=404, detail="Garage không trả về Secret Key cho key này.")
    _secret_cache[key_id] = secret
    return {
        "id": norm["id"],
        "name": norm["name"],
        "secretAccessKey": secret,
    }


@app.patch("/api/keys/{key_id}")
async def api_update_key(key_id: str, payload: dict):
    name = payload.get("name")
    if name is not None:
        name = str(name).strip()
        if not KEY_NAME_RE.match(name):
            raise HTTPException(
                status_code=400,
                detail="Tên key không hợp lệ: 1–64 ký tự, gồm chữ, số, dấu ., _, -, bắt đầu bằng chữ hoặc số.",
            )
    can_create = payload.get("canCreateBucket")
    if can_create is not None:
        can_create = bool(can_create)
    if name is None and can_create is None:
        raise HTTPException(status_code=400, detail="Không có thay đổi nào để cập nhật.")
    data, _ = await admin.update_key(key_id, name=name, can_create_bucket=can_create)
    return normalize_key(data if isinstance(data, dict) else {})


@app.delete("/api/keys/{key_id}")
async def api_delete_key(key_id: str):
    global _selected_key_id
    await admin.delete_key(key_id)
    _secret_cache.pop(key_id, None)
    _s3_clients.pop(key_id, None)
    if _selected_key_id == key_id:
        _selected_key_id = None
    return {"ok": True, "message": "Đã xóa key."}


# ---------------------------------------------------------------------------
# Objects (S3 qua boto3)
# ---------------------------------------------------------------------------
def _classify_key(key: str) -> str:
    low = key.lower()
    if low.endswith(IMAGE_EXTS):
        return "image"
    if low.endswith(VIDEO_EXTS):
        return "video"
    if low.endswith(AUDIO_EXTS):
        return "audio"
    if low.endswith(".pdf"):
        return "pdf"
    if low.endswith(TEXT_EXTS):
        return "text"
    if low.endswith((".zip", ".tar", ".gz", ".7z", ".rar", ".bz2", ".xz")):
        return "archive"
    return "file"


@app.get("/api/objects")
async def api_list_objects(
    bucket: str = Query(...),
    prefix: str = Query(""),
    search: str = Query(""),
):
    client, s3info = await get_s3_client(bucket)
    if client is None:
        raise s3_not_configured_error()
    try:
        search_clean = search.strip().lower()
        folders = []
        files = []
        is_truncated = False

        if search_clean:
            # Khi tìm kiếm: duyệt sâu trong prefix hiện tại để tìm mọi file khớp tên
            kwargs: dict[str, Any] = {"Bucket": bucket, "MaxKeys": 1000}
            if prefix:
                kwargs["Prefix"] = prefix
            resp = client.list_objects_v2(**kwargs)
            is_truncated = bool(resp.get("IsTruncated"))
            for obj in resp.get("Contents", []):
                key = obj.get("Key", "")
                if key == prefix or key.endswith("/"):
                    continue
                if search_clean not in key.lower():
                    continue
                kind = _classify_key(key)
                files.append(
                    {
                        "key": key,
                        "name": key.split("/")[-1],
                        "size": _num(obj.get("Size")),
                        "lastModified": str(obj.get("LastModified") or ""),
                        "isImage": kind == "image",
                        "kind": kind,
                    }
                )
        else:
            kwargs = {"Bucket": bucket, "Delimiter": "/", "MaxKeys": 1000}
            if prefix:
                kwargs["Prefix"] = prefix
            resp = client.list_objects_v2(**kwargs)
            is_truncated = bool(resp.get("IsTruncated"))
            folders = [
                {
                    "key": p.get("Prefix", ""),
                    "name": p.get("Prefix", "").rstrip("/").split("/")[-1],
                }
                for p in resp.get("CommonPrefixes", [])
            ]
            for obj in resp.get("Contents", []):
                key = obj.get("Key", "")
                if key == prefix or key.endswith("/"):
                    continue
                kind = _classify_key(key)
                files.append(
                    {
                        "key": key,
                        "name": key.split("/")[-1],
                        "size": _num(obj.get("Size")),
                        "lastModified": str(obj.get("LastModified") or ""),
                        "isImage": kind == "image",
                        "kind": kind,
                    }
                )

        return {
            "bucket": bucket,
            "prefix": prefix,
            "folders": folders,
            "files": files,
            "isTruncated": is_truncated,
            "s3Key": {
                "keyId": s3info["keyId"],
                "keyName": s3info["keyName"],
                "source": s3info["source"],
                "bucketPermissions": s3info["bucketPermissions"],
            },
        }
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        raise _s3_error_to_http(exc)


@app.post("/api/objects/folder")
async def api_create_folder(payload: dict):
    bucket = (payload.get("bucket") or "").strip()
    prefix = (payload.get("prefix") or "").strip()
    name = (payload.get("name") or "").strip().strip("/")
    if not bucket or not name:
        raise HTTPException(status_code=400, detail="Vui lòng nhập tên thư mục.")
    if ".." in name or "\\" in name:
        raise HTTPException(status_code=400, detail="Tên thư mục không được chứa '..' hoặc '\\'.")
    client, _ = await get_s3_client(bucket)
    if client is None:
        raise s3_not_configured_error()
    folder_key = f"{prefix.rstrip('/')}/{name}/" if prefix else f"{name}/"
    try:
        client.put_object(Bucket=bucket, Key=folder_key, Body=b"")
        return {"ok": True, "key": folder_key, "name": name}
    except Exception as exc:  # noqa: BLE001
        raise _s3_error_to_http(exc)


@app.post("/api/objects/upload")
async def api_upload_objects(
    bucket: str = Query(...),
    prefix: str = Query(""),
    files: list[UploadFile] = File(...),
):
    client, _ = await get_s3_client(bucket)
    if client is None:
        raise s3_not_configured_error()
    if not files:
        raise HTTPException(status_code=400, detail="Chưa chọn file nào để tải lên.")
    uploaded, failed = [], []
    for upload in files:
        filename = (upload.filename or "file").split("/")[-1].split("\\")[-1]
        if not filename:
            continue
        key = f"{prefix.rstrip('/')}/{filename}" if prefix else filename
        content_type = upload.content_type or mimetypes.guess_type(filename)[0] or "application/octet-stream"
        try:
            data = await upload.read()
            client.upload_fileobj(
                io.BytesIO(data),
                bucket,
                key,
                ExtraArgs={"ContentType": content_type},
            )
            uploaded.append({"key": key, "name": filename, "size": len(data)})
        except Exception as exc:  # noqa: BLE001
            failed.append({"name": filename, "error": str(exc)})
    if failed and not uploaded:
        raise _s3_error_to_http(Exception(failed[0]["error"]))
    return {"uploaded": uploaded, "failed": failed}


async def _s3_get_object(bucket: str, key: str):
    client, _ = await get_s3_client(bucket)
    if client is None:
        raise s3_not_configured_error()
    try:
        return client.get_object(Bucket=bucket, Key=key)
    except Exception as exc:  # noqa: BLE001
        raise _s3_error_to_http(exc)


@app.get("/api/objects/download")
async def api_download_object(bucket: str = Query(...), key: str = Query(...)):
    obj = await _s3_get_object(bucket, key)
    filename = key.split("/")[-1] or "download"
    ascii_name = re.sub(r'[^A-Za-z0-9._\- ]', '_', filename)
    utf8_name = quote(filename)
    return StreamingResponse(
        obj["Body"],
        media_type=obj.get("ContentType") or "application/octet-stream",
        headers={
            "Content-Disposition": f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{utf8_name}"
        },
    )


@app.get("/api/objects/preview")
async def api_preview_object(bucket: str = Query(...), key: str = Query(...)):
    obj = await _s3_get_object(bucket, key)
    return StreamingResponse(
        obj["Body"],
        media_type=obj.get("ContentType") or mimetypes.guess_type(key)[0] or "application/octet-stream",
        headers={"Content-Disposition": "inline"},
    )


@app.get("/api/objects/text")
async def api_preview_text(bucket: str = Query(...), key: str = Query(...)):
    obj = await _s3_get_object(bucket, key)
    max_bytes = 256 * 1024
    raw = obj["Body"].read(max_bytes + 1)
    truncated = len(raw) > max_bytes
    if truncated:
        raw = raw[:max_bytes]
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        text = raw.decode("latin-1", errors="replace")
    return {
        "key": key,
        "text": text,
        "truncated": truncated,
        "contentType": obj.get("ContentType") or "text/plain",
    }


@app.delete("/api/objects")
async def api_delete_object(bucket: str = Query(...), key: str = Query(...)):
    client, _ = await get_s3_client(bucket)
    if client is None:
        raise s3_not_configured_error()
    try:
        if key.endswith("/"):
            deleted = 0
            continuation: str | None = None
            while True:
                kwargs: dict[str, Any] = {"Bucket": bucket, "Prefix": key, "MaxKeys": 1000}
                if continuation:
                    kwargs["ContinuationToken"] = continuation
                resp = client.list_objects_v2(**kwargs)
                targets = [{"Key": o["Key"]} for o in resp.get("Contents", [])]
                if targets:
                    client.delete_objects(Bucket=bucket, Delete={"Objects": targets})
                    deleted += len(targets)
                if not resp.get("IsTruncated"):
                    break
                continuation = resp.get("NextContinuationToken")
            return {"ok": True, "deleted": deleted}
        client.delete_object(Bucket=bucket, Key=key)
        return {"ok": True, "deleted": 1}
    except Exception as exc:  # noqa: BLE001
        raise _s3_error_to_http(exc)


@app.post("/api/objects/delete-batch")
async def api_delete_batch(payload: dict):
    bucket = (payload.get("bucket") or "").strip()
    keys_to_del = payload.get("keys") or []
    if not bucket or not isinstance(keys_to_del, list) or not keys_to_del:
        raise HTTPException(status_code=400, detail="Chưa chọn mục nào để xóa.")
    client, _ = await get_s3_client(bucket)
    if client is None:
        raise s3_not_configured_error()
    try:
        deleted = 0
        single_keys: list[dict[str, str]] = []
        for k in keys_to_del:
            k_str = str(k)
            if k_str.endswith("/"):
                resp = client.list_objects_v2(Bucket=bucket, Prefix=k_str, MaxKeys=1000)
                targets = [{"Key": o["Key"]} for o in resp.get("Contents", [])]
                if targets:
                    client.delete_objects(Bucket=bucket, Delete={"Objects": targets})
                    deleted += len(targets)
            else:
                single_keys.append({"Key": k_str})
        for i in range(0, len(single_keys), 1000):
            chunk = single_keys[i : i + 1000]
            client.delete_objects(Bucket=bucket, Delete={"Objects": chunk})
            deleted += len(chunk)
        return {"ok": True, "deleted": deleted}
    except Exception as exc:  # noqa: BLE001
        raise _s3_error_to_http(exc)


# ---------------------------------------------------------------------------
# Phục vụ giao diện tĩnh
# ---------------------------------------------------------------------------
if STATIC_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.get("/")
async def index():
    index_file = STATIC_DIR / "index.html"
    if not index_file.exists():
        return {"message": "Garage Web UI backend đang chạy. Thiếu file index.html."}
    return FileResponse(
        str(index_file),
        headers={"Cache-Control": "no-store, no-cache, must-revalidate"},
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("app.main:app", host="0.0.0.0", port=int(os.environ.get("PORT", "8000")))
