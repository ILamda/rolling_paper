# 서버에 올리기

이 앱은 **Node.js 22.13 이상**만 있으면 돌아가고, 데이터는 파일 하나(SQLite)에 저장됩니다.
그래서 **재시작해도 디스크가 유지되는 서버**에 올려야 합니다.

| 방법 | 이런 경우 추천 | 비용·난이도 |
|---|---|---|
| A. 리눅스 서버 직접 (VPS, 사내 서버) | 서버를 이미 갖고 있거나 도메인을 직접 관리할 때 | 월 5천~1만 원대 / 중간 |
| B. Docker | Docker를 쓰는 서버가 있을 때 | 서버에 따라 / 쉬움 |
| C. 클라우드 플랫폼 (Railway, Fly.io, Render) | 서버 관리 없이 빨리 띄우고 싶을 때 | 월 몇 달러 / 가장 쉬움 |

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

## C. 클라우드 플랫폼 (Railway 예시)
1. railway.app 에서 GitHub 저장소를 연결해 새 프로젝트를 만듭니다. (Dockerfile을 자동으로 인식)
2. **Volume** 을 추가하고 마운트 경로를 `/data` 로 정합니다. ← 꼭 해야 합니다
3. Variables에 `ADMIN_PASSWORD` 를 넣습니다.
4. Settings → Networking 에서 도메인을 발급받거나 내 도메인을 연결합니다. (HTTPS 자동)

Fly.io, Render도 같습니다. **볼륨(Persistent Disk)을 `/data`에 붙이는 것**만 잊지 마세요.
디스크가 없는 무료 요금제에서는 재배포할 때마다 데이터가 지워집니다.

---

## 배포 후 체크리스트
- [ ] `https://도메인/admin` 에 전체 관리자로 로그인된다
- [ ] 명단을 등록하고 접속 코드를 인쇄/CSV로 받았다
- [ ] 지역 매니저 비밀번호를 정해서 각 지역 운영진에게 전달했다
- [ ] 지역별 공개 시각(행사 종료 시각)을 정했다
- [ ] 테스트 코드 하나로 로그인해서 쪽지를 보내 봤다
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
