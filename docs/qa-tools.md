# 下游專用 QA 瀏覽器

這套工具只保留在 `irons163` fork 的開發分支；測試工具與說明不送上游。它讀取本機遊戲，用 Playwright 開啟獨立的暫存瀏覽器，只在送給這個瀏覽器的 JavaScript 回應中注入鎖血與 5 倍速。工具不寫入遊戲目錄，Pages 也只打包遊戲目錄，因此正式遊戲與 fork 測試站都維持原本玩法。

## 啟動

先安裝 Node.js 24 以上、Python 3，以及此專案的開發依賴：

```sh
npm ci
# 已安裝 Google Chrome 可直接使用；否則先安裝 Playwright Chromium：
npx playwright install chromium
npm run qa
```

`npm run qa` 明確開啟鎖血與 5 倍速。左下角 **QA 測試瀏覽器** 面板可獨立切換兩個功能，也可收合：

- 鎖血：阻擋原本 `hurtPlayer` 的傷害，不補滿血、不提高攻擊力，也不阻止關卡超時等非傷害失敗條件。
- 5 倍速：即時戰鬥的模擬時間直接改為 5 倍，不疊乘遊戲原本的倍速。適用一般關卡、高階關卡、Ms008 與塔；錄影重播沿用原本重播控制。
- 關閉倍速：恢復該模式原本的速度選項與限制，並非強制 1 倍。
- 開啟 QA 倍速時以 QA 面板顯示為準；遊戲內原倍速按鈕保留設定，關閉 QA 倍速後恢復該設定。
- `npm run qa:normal`：使用同樣隔離的 QA 瀏覽器，兩個開關預設關閉，方便比較正常玩法。

關閉 QA 視窗或在終端機按 Ctrl+C，瀏覽器與本機伺服器一起結束。QA 角色存檔不保留，也不讀取日常 Chrome、正式站或 fork Pages 的存檔。此工具阻擋對外 HTTP / WebSocket 及檔案下載；多人功能不在這個模式測試。

## 測另一個功能分支

QA 工具留在下游，功能分支可以保持乾淨。從有 QA 工具的 checkout 執行：

```sh
npm run qa -- --checkout /absolute/path/to/feature-worktree
```

目標 checkout 需包含遊戲目錄與 `serve_local.py`；工具只讀取這些遊戲檔案，執行該 checkout 的本機伺服器，不切換或提交目標分支。送上游的 PR 僅使用功能分支，不把整個 `dev` 或 QA 工具一併帶過去。

主 bundle 在啟動時讀取；修改它後請關閉並重新執行 QA 啟動器。

## 驗證與維護

```sh
npm run test:qa
```

測試涵蓋真實遊戲受傷、切回原規則、原本 3 倍不被乘成 15 倍、隔離存檔、外連阻擋，以及未注入回應不含 QA 功能。遊戲 bundle 的注入點必須唯一；上游改版導致找不到或出現重複時，啟動器直接失敗，不會顯示已開啟卻實際沒作用的工具。

此 fork 的 Pages 驗證也會掃描發布目錄，若出現 QA hook 或面板就阻擋部署。這項檢查不需要安裝瀏覽器，不影響原本略過完整測試的開發流程。

只修改 `tests/qa/` 的回應注入並重新驗證。不要將注入結果存回 `build/`、加入 `isStandaloneGame()` 作弊預設值，或用重新產生 precache 把 QA 內容發布出去。
