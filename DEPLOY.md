# 서버에 올리기

이 앱은 **Node.js 22.13 이상**만 있으면 돌아가고, 데이터는 파일 하나(SQLite)에 저장됩니다.
그래서 **재시작해도 디스크가 유지되는 서버**에 올려야 합니다.

| 방법 | 이런 경우 추천 | 비용·난이도 |
|---|---|---|
| A. 리눅스 서버 직접 (VPS, 사내 서버) | 서버를 이미 갖고 있거나 도메인을 직접 관리할 때 | 월 5천~1만 원대 / 중간 |
| B. Docker | Docker를 쓰는 서버가 있을 때 | 서버에 따라 / 쉬움 |
| C. Railway (추천) | 서버 관리 없이 빨리 띄우고 싶을 때 | 월 5달러 안팎 / 가장 쉬움 |

> 280명, 수천 장 규모면 가장 작은 사양(CPU 1개, 메모리 512MB~1GB)으로 충분합니다.

---

## A. 리눅스 서버에 직접 올리기 (Ubuntu 기준)

### 1) Node.js 22 설치
```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs nginx git
node -v   # v22.13 이상인지 확인
```

### 2) 코드 받기
```bash
sudo useradd --system --create-home rollingpaper
sudo git clone https://github.com/ilamda/rolling_paper.git /opt/rolling-paper
cd /opt/rolling-paper
sudo npm ci --omit=dev
sudo mkdir -p /var/lib/rolling-paper
sudo chown -R rollingpaper /var/lib/rolling-paper
```
> 코드가 아직 main이 아닌 다른 브랜치에 있다면 `git clone -b 브랜치이름 ...` 으로 받으세요.
> 저장소가 비공개라면 서버에서 GitHub 로그인(배포 키 또는 토큰)이 필요합니다.

### 3) 환경 설정
```bash
sudo cp deploy/rolling-paper.env.example /etc/rolling-paper.env
sudo nano /etc/rolling-paper.env      # ADMIN_PASSWORD를 꼭 바꾸세요
sudo chmod 600 /etc/rolling-paper.env
```

### 4) 자동 실행 등록
```bash
sudo cp deploy/rolling-paper.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now rolling-paper
sudo systemctl status rolling-paper   # active (running) 이면 성공
```

### 5) 도메인 + HTTPS
도메인 DNS에서 A 레코드를 서버 IP로 연결한 뒤:
```bash
sudo cp deploy/nginx.conf /etc/nginx/sites-available/rolling-paper
sudo nano /etc/nginx/sites-available/rolling-paper   # 도메인 이름 바꾸기
sudo ln -s /etc/nginx/sites-available/rolling-paper /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo apt-get install -y certbot python3-certbot-nginx
sudo certbot --nginx -d paper.example.com
```
이제 `https://도메인` 으로 접속하면 됩니다. 관리자 화면은 `https://도메인/admin` 입니다.

### 6) 업데이트할 때
```bash
cd /opt/rolling-paper && sudo git pull && sudo npm ci --omit=dev && sudo systemctl restart rolling-paper
```

---

## B. Docker
```bash
docker build -t rolling-paper .
docker run -d --name rolling-paper --restart unless-stopped \
  -p 3000:3000 -v rolling-paper-data:/data \
  -e ADMIN_PASSWORD='여기에-긴-비밀번호' rolling-paper
```
`-v rolling-paper-data:/data` 가 데이터를 보존하는 부분입니다. 빼면 재시작할 때 쪽지가 사라져요.
HTTPS는 A의 5)처럼 nginx를 앞에 두면 됩니다.

---

## C. Railway (추천)

저장소에 `railway.toml`이 있어서 Railway가 Dockerfile로 빌드하고, `/healthz`로 서버 상태를 확인합니다.

1. **프로젝트 만들기**: railway.com 에 GitHub 계정으로 로그인 → New Project → Deploy from GitHub repo → `ilamda/rolling_paper` 선택
2. **브랜치 지정**: 서비스 Settings → Source 에서 배포할 브랜치를 고릅니다. (main에 합쳤다면 main)
3. **볼륨 붙이기** ← 꼭 해야 합니다
   서비스를 오른쪽 클릭(또는 `⌘K`) → Attach Volume → Mount path에 `/data` 입력
4. **환경 변수**: Variables 탭에서 `ADMIN_PASSWORD` 추가 (전체 관리자 비밀번호, 길게)
   `PORT`, `DB_FILE`, `COOKIE_SECURE`는 Dockerfile에 이미 들어 있어서 넣지 않아도 됩니다.
   지역 운영진 비밀번호도 여기서 한 번에 정할 수 있어요: `MANAGER_PASSWORDS` = `대전=비번1,대구=비번2,부산=비번3`
   (관리자 화면 로그인에서 역할을 '대전 운영진'처럼 고르고 그 지역 비밀번호를 넣으면 됩니다)
5. **배포 확인**: Deployments 탭에서 초록색(Active)이 되면 Settings → Networking → Generate Domain 으로 임시 주소를 만들어 접속해 봅니다.
6. **내 도메인 연결**: Settings → Networking → Custom Domain 에 `paper.alittlegarden.kr` 입력
   Railway가 알려 주는 값을 도메인 DNS 관리 화면에 넣습니다.

   | 종류 | 이름(호스트) | 값 |
   |---|---|---|
   | CNAME | `paper` | Railway가 보여 주는 주소 (예: `abcd1234.up.railway.app`) |
   | TXT | Railway가 요청하면 | Railway가 보여 주는 값 |

   DNS가 반영되면(보통 몇 분, 길면 몇 시간) HTTPS 인증서가 자동으로 붙습니다.
7. `https://paper.alittlegarden.kr/admin` 에 `ADMIN_PASSWORD`로 로그인해서 명단을 등록합니다.

> 서비스 인스턴스(Replicas)는 **1개**로 두세요. 데이터가 볼륨의 파일 하나에 있어서 여러 개로 늘리면 안 됩니다.

**백업**: Railway 볼륨 화면의 Backups에서 스냅샷을 만들 수 있어요(요금제에 따라 다름). 행사 직전·직후에 한 번씩 만들어 두세요.

Fly.io, Render도 방법은 같습니다. **볼륨(Persistent Disk)을 `/data`에 붙이는 것**만 잊지 마세요.

---

## 배포 후 체크리스트
- [ ] `https://도메인/admin` 에 전체 관리자로 로그인된다
- [ ] 명단을 등록하고 지역별 입장 링크·QR을 공유했다
- [ ] 지역 매니저 비밀번호를 정해서 각 지역 운영진에게 전달했다
- [ ] 지역별 공개 시각(행사 종료 시각)을 정했다
- [ ] 입장 링크로 들어가 이름을 고르고 PIN을 정해 쪽지를 보내 봤다 (테스트 뒤에는 PIN 초기화)
- [ ] 휴대폰으로도 접속해 봤다 (대부분 휴대폰으로 씁니다)

## 백업
행사 직전·직후에는 꼭 백업해 두세요. 서버가 켜진 상태에서도 안전하게 복사됩니다.
```bash
cd /opt/rolling-paper && sudo -u rollingpaper DB_FILE=/var/lib/rolling-paper/rolling-paper.db npm run backup
```
매일 새벽 3시에 자동 백업하려면 `sudo crontab -u rollingpaper -e` 에 아래 줄을 추가합니다.
```
0 3 * * * cd /opt/rolling-paper && DB_FILE=/var/lib/rolling-paper/rolling-paper.db /usr/bin/npm run -s backup
```
