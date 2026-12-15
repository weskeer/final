# 團購系統
Node.js 22、Express、MongoDB Atlas。`npm install`，複製 `.env.example` 為 `.env`，設定 Atlas URI 與隨機 JWT_SECRET（至少32字元），`npm start`，開啟 http://localhost:3000。Atlas 建立資料庫使用者及允許執行主機 IP。部署可使用 Node Web Service，設定相同環境變數及 npm start。勿提交 .env。
測試：npm test；手動以兩個帳號註冊、登入、發起有效期間團購、另一人下單及更新、發起人查看統計、取消訂單、刪除團購。原 SQL 不匯入，請重新註冊。
