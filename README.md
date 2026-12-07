# Garage Web UI — Giao diện quản trị Garage (tiếng Việt)

Giao diện web tự viết để quản trị Garage trên server `roser`, thay cho việc
gõ lệnh CLI hay dùng garage-webui của bên thứ ba. Toàn bộ giao diện bằng
tiếng Việt, chỉ 1 màu chủ đạo hồng đặc sáng (`#ec4899`, KHÔNG gradient),
có chế độ sáng / tối (chọn trong menu profile ở góc phải topbar), 6 trang
(Tổng quan, Buckets, Khóa &amp; quyền, File &amp; ảnh, Bố cục, Cài lên server),
dùng Tailwind CSS + component kiểu shadcn + icon Lucide (logo dùng icon, không dùng ảnh).

![Giao diện](docs/screenshot-dashboard.png)
> Ảnh chụp màn hình: thêm file `docs/screenshot-dashboard.png` sau khi chạy
> thử trên server (chụp tab Tổng quan, Bucket và File).

## Tính năng

| Tab | Làm được gì |
| --- | --- |
| **Tổng quan** | Tình trạng cluster (khỏe mạnh / suy giảm / không khả dụng), node ID/hostname/zone/dung lượng/phiên bản, tổng số bucket/key/file, thanh dung lượng đã dùng trên 40 GB đã gán. |
| **Bucket** | Liệt kê bucket kèm số file + dung lượng, tạo bucket (kiểm tra tên hợp lệ), xóa bucket (xác nhận, chỉ xóa được khi bucket rỗng), xem chi tiết bucket. |
| **Khóa** | Liệt kê key, tạo key — **Secret key chỉ hiện 1 lần** kèm nút sao chép và cảnh báo lưu lại ngay, xóa key (xác nhận), gán/thu hồi quyền Đọc / Ghi / Chủ sở hữu cho từng key trên từng bucket. |
| **File** | Duyệt file theo thư mục (tiền tố key), tìm theo tên, tải lên 1 hoặc nhiều file, tải xuống, xóa file/thư mục, xem trước ảnh trực tiếp, sao chép key của file. |
| **Bố cục** | Xem layout cluster, danh sách node, dung lượng đã gán (chỉ xem, không đổi layout ở đây để tránh làm hỏng cluster). |

Mọi thao tác đều báo thành công / lỗi bằng toast tiếng Việt.

## Kiến trúc

```
Trình duyệt  ──HTTP──▶  admin-ui (FastAPI, cổng 8000 trong container)
                          │  • Phục vụ giao diện tĩnh (app/static/)
                          │  • Proxy sang Garage Admin API bằng admin token
                          │  • Gọi S3 API bằng boto3 (khi đã có key S3)
                          ▼
                       Garage (container "garage")
                          • Admin API :3903  (Bearer admin token)
                          • S3 API    :3900  (region "garage")
```

- **Admin token không bao giờ lộ ra trình duyệt.** Trình duyệt chỉ gọi
  API của backend này (`/api/...`); backend mới là bên cầm token gọi
  Garage Admin API.
- **Admin API:** backend ưu tiên dùng **Admin API v2** (bản hiện hành trên
  Garage 2.x — xem OpenAPI `garage-admin-v2.json` của Garage), tự động
  fallback sang **v1** (deprecated từ Garage 2.0) nếu v2 trả 404/405.
  Các endpoint v2 đã kiểm chứng:
  `GET /v2/GetClusterStatus`, `GET /v2/GetClusterHealth`,
  `GET /v2/GetClusterLayout`, `GET /v2/ListBuckets`,
  `GET /v2/GetBucketInfo`, `POST /v2/CreateBucket`,
  `POST /v2/DeleteBucket?id=`, `GET /v2/ListKeys`,
  `GET /v2/GetKeyInfo` (kèm `?showSecretKey=true` để lấy secret của key),
  `POST /v2/CreateKey`, `POST /v2/DeleteKey`,
  `POST /v2/AllowBucketKey`, `POST /v2/DenyBucketKey`.
  Lưu ý tương thích: `ListBucketsInfo` / `ListKeysInfo` chỉ có từ Garage
  v2.5.0+, roser chạy v2.4.1 nên backend dùng `ListBuckets` / `ListKeys`
  rồi gọi `GetBucketInfo` / `GetKeyInfo` theo từng id.
  Lưu ý ngữ nghĩa đặc biệt của Garage: `AllowBucketKey` chỉ **bật** cờ
  = true, `DenyBucketKey` chỉ **tắt** cờ = true (cờ = false giữ nguyên),
  nên backend đọc quyền hiện tại rồi gọi Allow/Deny theo từng cờ thay đổi.
- **File (S3):** dùng boto3, `signature_version=s3v4`,
  `addressing_style=path` (Garage không có `root_domain` nên không dùng
  virtual-host style được). Tab File **không cần** `S3_ACCESS_KEY_ID` /
  `S3_SECRET_ACCESS_KEY` trong `.env`: backend tự lấy secret của key qua
  Admin API (`GET /v2/GetKeyInfo?showSecretKey=true`, chỉ admin token mới
  gọi được) và giữ trong bộ nhớ tiến trình — secret không ghi file, không
  trả về trình duyệt. Thứ tự chọn key: biến môi trường (nếu có) > key đã
  chọn trên giao diện > key tên `app-key` > key có quyền đọc trên bucket
  đang mở > key đầu tiên. Tạo key ở tab Khóa xong là tab File dùng được
  ngay, không cần chạy lại container. Nếu chưa có key nào, tab File hiện
  hướng dẫn tạo key, các tab còn lại vẫn chạy bình thường.

## Cài đặt trên roser

Yêu cầu: Garage đã chạy bằng Docker Compose trong `/opt/garage`
(container `garage`, đã gán layout), Docker đã bật.

### 1. Sao chép code lên server

```bash
# Trên roser, trong /opt/garage:
git clone https://github.com/son261103/garage_web_ui.git admin-ui
# Lưu ý: thư mục đích phải là /opt/garage/admin-ui (nằm trong /opt/garage
# để docker-compose.yml dưới đây trỏ build: ./admin-ui cho đúng).
```

Repo đã có **đầy đủ file để chạy bằng Docker Compose**:
[`docker-compose.yml`](docker-compose.yml) (cả 2 service `garage` + `admin-ui`),
[`garage.toml.example`](garage.toml.example) (mẫu config Garage),
[`.env.example`](.env.example) (mẫu biến môi trường),
[`install.sh`](install.sh) (script kiểm tra + build + chạy),
[`compose-snippet.yml`](compose-snippet.yml) (chỉ đoạn service `admin-ui`,
dùng khi đã có sẵn file compose của Garage và chỉ muốn ghép thêm).

### 2. Thêm service `admin-ui` vào `/opt/garage/docker-compose.yml`

Có 2 cách — chọn 1:
- **Cách A (khuyên dùng):** chép file [`docker-compose.yml`](docker-compose.yml)
  trong repo đè lên `/opt/garage/docker-compose.yml`. Service `garage` trong
  file này giống hệt cấu hình đang chạy trên roser, chỉ thêm `admin-ui`.
- **Cách B:** giữ nguyên file compose đã có, thêm đoạn trong file
  [`compose-snippet.yml`](compose-snippet.yml) vào cuối file:

Giữ nguyên service `garage` đã có, thêm đoạn trong file
[`compose-snippet.yml`](compose-snippet.yml) vào cuối file:

```yaml
services:
  admin-ui:
    build: ./admin-ui
    container_name: garage-admin-ui
    restart: unless-stopped
    ports:
      - "3910:8000"
    environment:
      GARAGE_ADMIN_URL: http://garage:3903
      GARAGE_ADMIN_TOKEN: ${GARAGE_ADMIN_TOKEN}
      S3_ENDPOINT_URL: http://garage:3900
      S3_REGION: garage
    depends_on:
      - garage
```

`GARAGE_ADMIN_TOKEN` lấy từ file `.env` trong `/opt/garage` (đã có sẵn
từ lúc cài Garage). **Không ghi token thật vào `docker-compose.yml`.**

### 3. Chạy lên

```bash
cd /opt/garage
bash admin-ui/install.sh
# hoặc chạy tay:
# docker compose up -d --build
# docker compose ps
# docker logs -f garage-admin-ui
```

Mở trình duyệt (đang bật Tailscale): **http://100.85.120.39:3910**

Kiểm tra nhanh: `curl http://100.85.120.39:3910/api/health`
phải trả `{"ok": true, "garage": {"connected": true, ...}}`.

### 4. Tạo bucket + key đầu tiên (bằng giao diện)

1. Tab **Bucket** → Tạo bucket, vd tên `media`.
2. Tab **Khóa** → Tạo key, vd tên `app-key` → **sao chép Secret key
   ngay** (chỉ hiện 1 lần).
3. Vẫn ở tab **Khóa**, bấm **Đổi quyền** ở dòng bucket `media` →
   tick **Đọc + Ghi** → Lưu.
4. Mở tab **File** — giao diện tự dùng key `app-key` vừa tạo, duyệt/tải
   file được ngay. Không cần điền gì vào `.env`, không cần chạy lại
   container. Nếu có từ 2 key trở lên, tab File có dropdown để đổi key
   đang dùng.

## Biến môi trường

| Biến | Bắt buộc | Mặc định | Ghi chú |
| --- | --- | --- | --- |
| `GARAGE_ADMIN_URL` | Không | `http://garage:3903` | Địa chỉ Admin API (trong mạng Docker dùng tên service `garage`). |
| `GARAGE_ADMIN_TOKEN` | **Có** | — | Token quản trị Garage (`admin_token` trong `garage.toml`). Không có token thì mọi tab đều báo lỗi kết nối. |
| `S3_ENDPOINT_URL` | Không | `http://garage:3900` | Địa chỉ S3 API. |
| `S3_REGION` | Không | `garage` | Phải khớp `s3_region` trong `garage.toml`. |
| `S3_ACCESS_KEY_ID` | Không | — | Tùy chọn — chỉ dùng khi muốn ép 1 key cố định cho tab File. Mặc định để trống, giao diện tự chọn key (thứ tự: env > key đã chọn > `app-key` > key có quyền trên bucket > key đầu tiên). |
| `S3_SECRET_ACCESS_KEY` | Không | — | Tùy chọn — secret tương ứng với `S3_ACCESS_KEY_ID` ở trên. |
| `PORT` | Không | `8000` | Cổng trong container. |

## Bảo mật — đọc kỹ trước khi dùng

- **Chỉ truy cập qua Tailscale.** Không mở cổng `3910` ra internet, không
  NAT port 3910 trên router. Ai vào được giao diện này là quản trị được
  toàn bộ Garage (tạo/xóa bucket/key).
- **Admin token là chìa khóa tổng.** Nó nằm trong file `.env` của Garage
  và được truyền vào container qua biến môi trường — không ghi token thật
  vào code, không commit file `.env` (đã có trong `.gitignore`), đặt
  `chmod 600` cho `.env` và `garage.toml`.
- **Secret key S3 chỉ hiện 1 lần** khi tạo key. Mất secret thì phải xóa
  key cũ và tạo key mới — không lấy lại được.
- **Secret key S3 không lưu file, không trả về trình duyệt.** Khi tab File
  cần dùng key, backend tự lấy secret qua Admin API bằng admin token rồi
  giữ trong bộ nhớ tiến trình (mất khi container chạy lại, lấy lại được
  ngay qua Admin API). Trình duyệt chỉ biết id/tên key đang dùng, không
  bao giờ thấy secret.
- **Garage không có versioning.** Đẩy file trùng key sẽ ghi đè mất bản
  cũ, xóa file là mất luôn. Muốn giữ bản cũ thì đẩy với key mới
  (vd thêm ngày giờ / UUID vào tên file).
- Giao diện này **không có đăng nhập riêng**. Nếu cần nhiều người dùng,
  hãy đặt nó sau 1 lớp xác thực (vd Tailscale ACL, reverse proxy có
  basic-auth) thay vì mở trực tiếp.

## Chạy thử ở máy local (không cần server)

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r app/requirements.txt
GARAGE_ADMIN_URL=http://100.85.120.39:3903 GARAGE_ADMIN_TOKEN=<token> \
  python -m uvicorn app.main:app --host 127.0.0.1 --port 8001
# Mở http://127.0.0.1:8001 — cần bật Tailscale để tới được roser.
```

## Gỡ bỏ

```bash
cd /opt/garage
docker compose stop admin-ui
docker compose rm -f admin-ui
# Xóa service "admin-ui" khỏi docker-compose.yml, rồi:
docker compose up -d
sudo rm -rf /opt/garage/admin-ui
```

Gỡ giao diện **không xóa dữ liệu Garage**: bucket, key và file trong
`meta/` + `data/` vẫn còn nguyên.

## Cấu trúc thư mục

```
garage-web-ui/
├── README.md               # File này
├── Dockerfile              # Python 3.12 slim, FastAPI + Uvicorn, cổng 8000
├── docker-compose.yml      # File compose ĐẦY ĐỦ: garage + admin-ui (đặt ở /opt/garage/)
├── compose-snippet.yml     # Đoạn service admin-ui để ghép vào /opt/garage/docker-compose.yml
├── garage.toml.example     # Mẫu config Garage (sao chép thành garage.toml)
├── install.sh              # Script kiểm tra + build + chạy trên roser
├── update.sh               # Cập nhật cả Garage + giao diện rồi chạy lại (1 lệnh: bash admin-ui/update.sh)
├── .env.example            # Mẫu biến môi trường (chỉ placeholder, không có secret thật)
├── .gitignore
└── app/
    ├── main.py             # Backend FastAPI + client Garage Admin API (v2, fallback v1) + S3 boto3
    ├── requirements.txt    # fastapi, uvicorn, httpx, boto3, python-multipart
    └── static/
        ├── index.html      # Giao diện (Tailwind + Lucide, dark/light mode)
        ├── app.js          # SPA: dashboard, bucket, key, file, layout
        └── style.css       # Component kiểu shadcn (card, nút, dialog, toast)
```

## Xử lý sự cố

| Triệu chứng | Cách xử lý |
| --- | --- |
| Giao diện báo “Không kết nối được tới Garage” | Kiểm tra `docker compose ps` trong `/opt/garage` (container `garage` phải Up), kiểm tra `GARAGE_ADMIN_TOKEN` có khớp token trong `/opt/garage/.env` không, rồi `docker compose restart admin-ui`. |
| Tab File báo “Chưa có key S3 nào” | Tạo key ở tab Khóa rồi gán quyền đọc/ghi cho bucket (mục 4 ở trên) — tab File tự dùng key đó ngay, không cần sửa `.env` hay chạy lại container. |
| Tab File dùng sai key / muốn đổi key | Tab File có dropdown đổi key (hiện khi có từ 2 key trở lên). Key đang dùng hiện ngay đầu tab File. |
| Tạo bucket báo tên không hợp lệ | Tên 3–63 ký tự, chỉ chữ thường, số, `-` và `.`, bắt đầu/kết thúc bằng chữ hoặc số. |
| Xóa bucket báo “chưa rỗng” | Xóa hết file trong bucket ở tab File trước, rồi xóa bucket. |
| Tạo key xong không thấy Secret nữa | Secret chỉ hiện 1 lần lúc tạo. Xóa key đó và tạo key mới, lần này sao chép ngay. |
| Đổi quyền không có tác dụng | Gán quyền xong, tải lại trang (nút Làm mới). Quyền mới chỉ áp dụng cho các request S3 sau đó, key cũ đã tạo presigned URL thì URL cũ vẫn theo quyền cũ. |


## Cheatsheet server `roser` + cập nhật code mới

### Thông tin web `garage-admin-ui` hiện tại

| Mục | Giá trị |
| --- | --- |
| Container | `garage-admin-ui` |
| Docker Compose service | `admin-ui` |
| Container `garage-admin-ui` port | `8000` |
| Host port | `3910` |
| Source code | `/opt/garage/admin-ui` |
| Compose file | `/opt/garage/docker-compose.yml` |
| Build | Build local từ `/opt/garage/admin-ui/Dockerfile`, không pull image `garage-admin-ui` từ registry |
| Garage container | `garage` |
| Garage image | `dxflrs/garage:v2.4.1` |
| Garage S3 endpoint | `http://100.85.120.39:3900` |
| S3 region | `garage` |
| Garage Admin API nội bộ | `http://garage:3903` |
| S3 API nội bộ | `http://garage:3900` |
| Secrets | Nằm trong `/opt/garage/.env`; **không in token/secret ra chat hoặc log** |

### Đường vào web

| Nơi truy cập | URL |
| --- | --- |
| Trên chính server | `http://localhost:3910` |
| Từ máy khác qua Tailscale | `http://100.85.120.39:3910` |
| Từ máy trong cùng LAN | `http://192.168.1.101:3910`, cần firewall cho phép port `3910` |
| Health check | `http://127.0.0.1:3910/api/health` |

- Web admin dùng **port `3910`**, không phải S3 API port `3900`.
- S3 endpoint cho app khác là `http://100.85.120.39:3900`, không phải URL web admin `...:3910`.
- Chỉ truy cập qua Tailscale; không mở port `3910` ra internet. Ai vào được web admin có quyền quản trị Garage.

### Kiểm tra nhanh

```bash
cd /opt/garage

docker compose ps admin-ui
curl -f http://127.0.0.1:3910/
curl -f http://127.0.0.1:3910/api/health

# Từ máy khác qua Tailscale:
curl -f http://100.85.120.39:3910/api/health
```

Đã kiểm tra `GET /` + `GET /api/health` trả HTTP `200` trên localhost; `GET /` + `GET /api/health` trả HTTP `200` qua Tailscale.
Mẫu health hiện tại: `ok=true`, `garage.connected=true`, `health=healthy`, `apiVersion=v2`, `s3Configured=false`.
`s3Configured=false` nghĩa là health check chưa tìm thấy S3 key dùng được cho tab File; web admin + cluster Garage vẫn chạy. Tạo key, gán permission cho bucket (tạo bucket trước nếu chưa có), rồi check lại. `s3Configured` không kiểm tra object PUT/GET.
`docker exec garage /garage bucket list` hiện chưa list bucket nào. Cluster hiện có **1 node**, cluster layout version `1`, Garage cluster `healthy`, dung lượng khoảng **37.3 GiB**.

### Có code mới cho `admin-ui`: build lại + chạy lại + logs

Code mới nằm trong `/opt/garage/admin-ui`. Compose service cần chạy là **`admin-ui`**, không phải tên container `garage-admin-ui`, khi dùng `docker compose`.

**Cách ngắn nhất, an toàn cho phần lớn thay đổi:**

```bash
cd /opt/garage

docker compose up -d --build admin-ui

docker compose ps admin-ui
docker compose logs -f --tail=100 admin-ui
```

- `docker compose up -d --build admin-ui`: build image mới từ code hiện tại, recreate container `garage-admin-ui`, chạy nền.
- Không cần `stop` + `rm` trước; `docker compose up -d --build` tự replace container cũ.
- Thay đổi static HTML/CSS/JS, Python code, `Dockerfile`, `app/requirements.txt`, env trong `/opt/garage/docker-compose.yml`, ... thường dùng lệnh này. `Ctrl+C` chỉ thoát `logs -f`, **không stop container**.
- `docker compose restart admin-ui` chỉ restart container cũ; **không nhận code mới / không rebuild image**.
- Nếu Docker cache làm build không nhận thay đổi, build lại không cache:

```bash
cd /opt/garage
docker compose build --no-cache admin-ui
docker compose up -d --force-recreate admin-ui
docker compose logs -f --tail=100 admin-ui
```

**Cách dừng container cũ + xóa container + tạo container mới:**

```bash
cd /opt/garage

docker compose stop admin-ui       # dừng container `garage-admin-ui`
docker compose rm -f admin-ui      # xóa container cũ, KHÔNG xóa data Garage
docker compose build admin-ui      # build image mới từ `/opt/garage/admin-ui`
docker compose up -d admin-ui      # tạo + chạy container mới
docker compose logs -f --tail=100 admin-ui
```

Có thể dùng Docker trực tiếp nếu không muốn dùng Compose `up`:

```bash
docker stop garage-admin-ui
docker rm garage-admin-ui
cd /opt/garage
docker compose up -d --build admin-ui   # hoặc tự `docker run` nếu không dùng Compose
docker logs -f --tail=100 garage-admin-ui
```

- Nếu tự `docker run`, phải map `-p 3910:8000`, truyền đúng env `GARAGE_ADMIN_URL`, `GARAGE_ADMIN_TOKEN`, `S3_ENDPOINT_URL`, `S3_REGION`, đặt container name `garage-admin-ui`, đặt container trong Docker network có service `garage`, và remove container cũ trước.
- Nếu chỉ chạy container mới mà container cũ vẫn đang chiếm port `3910`, phải stop/remove container cũ hoặc chọn host port khác.
- **Không dùng `docker compose down -v`, `docker volume prune`, `docker system prune -a`, hoặc xóa `/opt/garage/meta`, `/opt/garage/data`** khi chỉ update code. Chỉ `stop` + `rm` + `up` container admin UI; Garage bucket/key/file vẫn còn.
- `/opt/garage/admin-ui` là Git repo; trước khi pull/overwrite code nhớ `git -C /opt/garage/admin-ui diff`, và chỉ `git pull` khi worktree sạch hoặc đã backup thay đổi riêng.

### Lấy logs

```bash
cd /opt/garage

docker compose logs -f admin-ui                 # follow logs
docker compose logs -f --tail=100 admin-ui      # 100 dòng cuối + follow
docker compose logs --tail=200 admin-ui         # 200 dòng cuối, không follow
docker compose logs --since=10m admin-ui        # logs trong 10 phút gần đây
docker compose logs -f admin-ui garage          # logs web + Garage

docker logs -f garage-admin-ui                  # dùng tên container, không phải service name
docker logs --tail=100 garage-admin-ui
docker logs -f garage                           # logs Garage server
```

Khi web báo lỗi:

```bash
cd /opt/garage
docker compose ps
docker compose logs --tail=100 admin-ui garage
curl -f -v http://127.0.0.1:3910/api/health
```

- `docker compose ps`: xem container `garage`, `garage-admin-ui`, port mapping, health.
- `docker compose logs admin-ui`: xem traceback FastAPI/Uvicorn của web admin.
- `docker compose logs garage`: xem logs Garage S3/Admin API.
- `docker inspect garage-admin-ui` / `docker inspect garage`: xem mount, env, network nếu cần; **không paste output ra chat nếu có secret trong env**.

### Shortcut repo đã có

`admin-ui/update.sh` hiện hữu:

```bash
cd /opt/garage

bash admin-ui/update.sh --ui-only   # git pull + rebuild/restart, không update Garage
bash admin-ui/update.sh             # git pull + pull Garage image + rebuild/restart + health check
```

Cẩn thận: `update.sh` chạy `git pull` trong `admin-ui`, không phù hợp khi đang sửa code local chưa commit; dùng các lệnh `docker compose` ở trên khi chạy code mới tự viết.
