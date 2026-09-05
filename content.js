// content.js - Tối ưu cho Simplify.jobs dựa trên khung logic Indeed
let isCrawling = false;
let allJobs = [];
let maxPages = 1; // Ở Simplify, 1 "trang" tương ứng với 1 lần cuộn (load thêm job)
let hasExported = false;

const url = "https://script.google.com/macros/s/AKfycbwZyM19-hv2Z9Fz1z4lgnaOftjC4mDsCQrsD9IxTI3ChnjUBmoReELMOhQ8dIqsOHiY/exec";
let existingKeys = new Set();

// --- HELPERS ---
function wait(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
function randomDelay(min = 1200, max = 3500) {
    return new Promise(resolve => setTimeout(resolve, min + Math.random() * (max - min)));
}
function log(...args) { console.log("[Simplify Crawler]", ...args); }

// --- GOOGLE SHEETS LOGIC ---
async function sendToGoogleSheets(jobs) {
    const sheetName = "Simplify_Crawl_" + new Date().toLocaleDateString().replace(/\//g, '-');
    const payload = { sheetName, jobs };

    return new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({ action: "saveToSheets", url, payload }, response => {
            if (response && response.success) resolve(response.data);
            else reject(new Error(response?.error || "Unknown error"));
        });
    });
}

// --- UI PANEL ---
function createPanel() {
    if (document.querySelector("#indeed-crawler-panel")) return;

    const panel = document.createElement("div");
    panel.id = "indeed-crawler-panel"; // Giữ ID cũ để khớp với styles.css của bạn
    panel.innerHTML = `
    <div id="indeed-crawler-controls">
      <button id="indeed-start-btn">Bắt Đầu Thu Thập</button>
      <button id="indeed-stop-btn">Tạm Dừng & Xuất File</button>
      <button id="indeed-reset-btn">Xóa Dữ Liệu</button>
      <label style="margin-left: 10px;">
        Số lần cuộn tối đa:
        <input type="number" id="max-pages-input" value="${maxPages}" min="1" style="width: 50px;"/>
      </label>
    </div>
    <div id="indeed-crawler-status">Sẵn sàng quét Simplify.jobs</div>
    <div id="indeed-crawler-table-wrapper">
      <table id="indeed-crawler-table">
        <thead>
          <tr>
            <th>Company</th><th>Job Title</th><th>Link</th><th>Salary</th><th>Posted Date</th><th>Location</th><th>Scroll</th><th>Keyword</th>
          </tr>
        </thead>
        <tbody></tbody>
      </table>
    </div>
  `;
    document.body.appendChild(panel);

    document.getElementById("indeed-start-btn").onclick = () => {
        const currentSearch = new URLSearchParams(window.location.search).get("search") || "General";
        currentKeyword = currentSearch;
        startCrawl();
    };

    document.getElementById("indeed-stop-btn").onclick = async () => {
        isCrawling = false;
        chrome.storage.local.set({ isCrawling: false });
        updateStatus("Đã dừng và đang xử lý dữ liệu...");
        exportCSV();
        await sendToGoogleSheets(allJobs);
    };

    document.getElementById("indeed-reset-btn").onclick = () => {
        chrome.storage.local.clear();
        allJobs = [];
        existingKeys.clear();
        isCrawling = false;
        hasExported = false;
        document.querySelector("#indeed-crawler-table tbody").innerHTML = "";
        updateStatus("Đã xóa dữ liệu.");
        document.getElementById("indeed-start-btn").disabled = false;
    };
}

function updateStatus(text) {
    document.getElementById("indeed-crawler-status").textContent = text;
    log(text);
}

function appendToTable(job) {
    const tbody = document.querySelector("#indeed-crawler-table tbody");
    const row = document.createElement("tr");
    row.innerHTML = `
    <td>${job.company}</td>
    <td>${job.title}</td>
    <td><a href="${job.link}" target="_blank">Link</a></td>
    <td>${job.salary}</td>
    <td>${job.postedDate}
    <td>${job.location}</td>
    <td>${job.page}</td>
    <td>${job.keyword}</td>
  `;
    tbody.appendChild(row);
    tbody.scrollTop = tbody.scrollHeight;
}

// --- CRAWL LOGIC CHO SIMPLIFY (INFINITE SCROLL) ---
async function startCrawl() {
    if (isCrawling) return;

    const inputVal = document.getElementById("max-pages-input").value;
    maxPages = parseInt(inputVal) || 1;

    isCrawling = true;
    chrome.storage.local.set({ isCrawling, maxPages });
    document.getElementById("indeed-start-btn").disabled = true;
    updateStatus("Bắt đầu cuộn trang và quét dữ liệu...");
    await crawlLoop();
}

function getJobListContainer() {
    // Tìm container chứa các item job ở cột bên trái
    const candidates = [...document.querySelectorAll('div')].filter(el => {
        const style = window.getComputedStyle(el);
        const isScrollable = (style.overflowY === 'auto' || style.overflowY === 'scroll') && el.scrollHeight > el.clientHeight;
        return isScrollable && el.clientHeight > 300 && el.getBoundingClientRect().left < window.innerWidth / 2;
    });

    if (candidates.length > 0) {
        // Lấy container nằm sâu nhất chứa danh sách
        return candidates.sort((a, b) => b.innerText.length - a.innerText.length)[0];
    }
    return document.querySelector('main') || document.documentElement;
}

async function wheelScroll(container, times = 5) {
    for (let i = 0; i < times; i++) {
        container.scrollTop += 600;
        container.dispatchEvent(new Event('scroll', { bubbles: true }));
        await wait(250);
    }
}

async function crawlLoop() {
    let currentScroll = 0;
    let lastHeight = 0;

    while (isCrawling && currentScroll < maxPages) {
        updateStatus(`Đang quét dữ liệu lần cuộn thứ ${currentScroll + 1}...`);

        await scrapeCurrentJobs(currentScroll + 1);

        const container = getJobListContainer();
        if (!container) {
            log("Không tìm thấy job list container, dừng lại.");
            break;
        }

        await wheelScroll(container, 22);
        await wait(4000); // Đợi Simplify gọi API và render card mới

        const newHeight = container.scrollHeight;
        if (newHeight === lastHeight) {
            log("Đã chạm đáy — thử kích lại.");
            container.scrollTop -= 300;
            await wait(1000);
            await wheelScroll(container, 22);
            await wait(10000);
            container.scrollTop = container.scrollHeight;
            await wait(10000);
            if (container.scrollHeight === lastHeight) break;
            await scrapeCurrentJobs(currentScroll + 1); // Có job mới sau retry → quét lại
        }
        lastHeight = container.scrollHeight;
        currentScroll++;
    }
    finishCrawl("Hoàn thành quét dữ liệu.");
}

async function getShareLink(urlBefore) {
    // Ưu tiên 1: URL browser thay đổi sau khi click card (SPA navigation)
    if (window.location.href !== urlBefore) {
        return window.location.href;
    }

    // Ưu tiên 2: Click nút share và đọc clipboard
    const shareBtn =
        document.querySelector('button[aria-label*="share" i]') ||
        document.querySelector('button[aria-label*="copy link" i]') ||
        document.querySelector('button[title*="share" i]') ||
        document.querySelector('[data-testid*="share"]');

    if (shareBtn) {
        shareBtn.click();
        await wait(600);
        try {
            const clipText = await navigator.clipboard.readText();
            if (clipText && clipText.startsWith('http')) return clipText.trim();
        } catch (e) {
            log("Không đọc được clipboard:", e.message);
        }
    }

    return window.location.href;
}

    /**
     * Hàm tìm ngày đăng dựa trên class cụ thể đã xác định
     * @param {Element} card - Thẻ job card hiện tại
     * @returns {string} - Ngày đăng hoặc "N/A"
     */
    async function getPostedDate() {
    const detailPanel = document.querySelector('div.flex.flex-col.gap-4.lg\\:w-1\\/2.xl\\:w-2\\/5');
    if (!detailPanel) return "N/A";

    // 1. Tìm phần tử trigger (thẻ span chứa chữ "Confirmed live...")
    const triggerSpan = detailPanel.querySelector('span.cursor-help');

    if (triggerSpan) {
        // 2. Mô phỏng di chuột vào để kích hoạt tooltip
        triggerSpan.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
        triggerSpan.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));

        // 3. Đợi một chút để Radix UI đổi data-state và hiển thị tooltip
        await wait(600); 

        // 4. Tìm Tooltip Content - Thường Radix sẽ render ở cuối body hoặc gần đó
        // Chúng ta tìm theo nội dung "Posted on" như trong hình bạn gửi
        const portalNodes = document.querySelectorAll('[role="tooltip"], [data-side]');
        for (let node of portalNodes) {
            if (node.innerText.includes("Posted on")) {
                const dateMatch = node.innerText.match(/\d{1,2}\/\d{1,2}\/\d{4}/);
                const result = dateMatch ? dateMatch[0] : "N/A";
                
                // Di chuột ra để dọn dẹp trạng thái UI (optional)
                triggerSpan.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
                
                return result;
            }
        }
    }

    // Trường hợp dự phòng: Nếu ngày hiện sẵn không cần hover
    const pEl = detailPanel.querySelector('div.pb-2 p.mt-1.text-left.text-sm.text-gray-500');
    if (pEl && pEl.innerText.trim() !== "") {
        const dateMatch = pEl.innerText.match(/\d{1,2}\/\d{1,2}\/\d{4}/);
        if (dateMatch) return dateMatch[0];
    }

    return "N/A";
}

    function forceOpenDateTooltip() {
    // Tìm phần tử trigger có chứa data-state trong detail panel
    const element = document.querySelector('div[aria-describedby*="radix"]');
        if (element && element.getAttribute('data-state') === 'closed') {
            element.setAttribute('data-state', 'open');
            
            // Dùng MutationObserver để giữ trạng thái luôn mở trong lúc cào
            const observer = new MutationObserver(() => {
                if (element.getAttribute('data-state') == 'closed') {
                    element.setAttribute('data-state', 'delayed-open');
                }
            });
            observer.observe(element, { attributes: true });
            return observer;
        }
        return null;
    }

async function scrapeCurrentJobs(scrollNumber) {
    if (scrollNumber === 1) await wait(1000);

    // 1. Chỉ gom các phần tử thuộc cột danh sách việc làm bên trái
    const allElements = [...document.querySelectorAll('div, a')].filter(el => {
        const rect = el.getBoundingClientRect();
        // Cột danh sách nằm bên trái màn hình (< 45% chiều rộng)
        return rect.left >= 0 && rect.right <= window.innerWidth * 0.45 && rect.height >= 70 && rect.height <= 180;
    });

    // 2. Định danh chính xác Job Card: Chứa nút bookmark SVG và ít nhất 3 dòng text
    const jobCards = allElements.filter(el => {
        const hasBookmark = el.querySelector('svg');
        const text = el.innerText.trim();
        const lines = text.split('\n').map(s => s.trim()).filter(Boolean);
        return hasBookmark && lines.length >= 3 && !el.querySelector('input');
    });

    // Lọc bỏ thẻ cha/con trùng nhau
    const uniqueCards = jobCards.filter((card, index) => 
        !jobCards.some((other, otherIndex) => otherIndex !== index && other.contains(card))
    );

    log(`Tìm thấy ${uniqueCards.length} thẻ việc làm hợp lệ.`);

    for (let card of uniqueCards) {
        if (!isCrawling) break;

        try {
            const rawLines = card.innerText.split('\n').map(t => t.trim()).filter(Boolean);
            if (rawLines.length < 2) continue;

            // Dòng 1 luôn là Title, Dòng 2 luôn là Company
            const jobTitle = rawLines[0];
            const jobCompany = rawLines[1];

            // Bỏ qua nếu dính text điều hướng hoặc header
            if (jobTitle.toLowerCase().includes('jobs') || jobTitle.includes('Found ') || jobCompany.toLowerCase().includes('relevant')) {
                continue;
            }

            const jobKey = `${jobTitle}-${jobCompany}`;
            if (existingKeys.has(jobKey)) continue;

            let location = "N/A";
            let salary = "N/A";
            let postedDate = "N/A";

            // 1. Bóc tách trực tiếp từ các dòng text của thẻ job card bên trái
            for (let i = 2; i < rawLines.length; i++) {
                const line = rawLines[i];
                
                // Bóc tách Lương
                if (line.includes('$')) {
                    salary = line.split('·')[0].trim();
                }

                // Bóc tách Ngày đăng: nhận diện chuỗi tương đối (ago, yesterday) hoặc ngày tuyệt đối
                if (/\b(?:ago|yesterday|today|just now)\b/i.test(line) || /\d{1,2}\/\d{1,2}\/\d{4}/.test(line)) {
                    // Tách nếu dòng có dấu chấm phân cách (ví dụ: "$159k/yr · 18 days ago")
                    const parts = line.split('·');
                    const foundDatePart = parts.find(p => /\b(?:ago|yesterday|today|just now)\b/i.test(p) || /\d{1,2}\/\d{1,2}\/\d{4}/.test(p));
                    if (foundDatePart) {
                        postedDate = foundDatePart.trim();
                    }
                } 
                // Bóc tách Địa điểm
                else if (location === "N/A" && !line.includes('$') && (line.includes(',') || /Remote|Person|Hybrid/i.test(line))) {
                    location = line.trim();
                }
            }

            // Click card để mở xem chi tiết (nếu cần lấy link chi tiết)
            card.scrollIntoView({ block: 'nearest' });
            card.click();
            await wait(1000);

            // 2. Chỉ kiểm tra panel chi tiết nếu trên card chưa có ngày
            // QUAN TRỌNG: Chỉ quét trong vùng panel bên phải (> 45% màn hình), TUYỆT ĐỐI không quét document.body
            if (postedDate === "N/A") {
                const rightPanels = [...document.querySelectorAll('div, section, main')].filter(el => {
                    const rect = el.getBoundingClientRect();
                    return rect.left > window.innerWidth * 0.45 && rect.height > 200;
                });

                for (const panel of rightPanels) {
                    const match = panel.innerText.match(/(?:Updated|Posted)\s*(?:on)?\s*(\d{1,2}\/\d{1,2}\/\d{4})/i);
                    if (match) {
                        postedDate = match[1];
                        break;
                    }
                }
            }

            // Lấy link ứng tuyển từ nút "Apply" ở góc trên bên phải
            let jobLink = window.location.href;
            const applyBtn = document.querySelector('button[data-testid*="apply" i], a[href*="/j/"], a[data-testid*="apply" i]');
            if (applyBtn) {
                const parentLink = applyBtn.closest('a');
                if (parentLink && parentLink.href) {
                    jobLink = parentLink.href;
                }
            }

            const job = {
                company: jobCompany,
                title: jobTitle,
                link: jobLink,
                salary: salary,
                postedDate: postedDate,
                location: location,
                page: scrollNumber,
                keyword: document.title.split('|')[0].trim()
            };

            allJobs.push(job);
            existingKeys.add(jobKey);
            appendToTable(job);
            chrome.storage.local.set({ allJobs });

            await wait(500);
        } catch (e) {
            console.error("Lỗi parse card:", e);
        }
    }
}

async function finishCrawl(reason) {
    updateStatus(`${reason} Đang xuất file...`);
    if (!hasExported) {
        exportCSV();
        hasExported = true;
    }
    try {
        await sendToGoogleSheets(allJobs);
        updateStatus(`Xong! Đã lưu ${allJobs.length} jobs vào Sheets & CSV.`);
    } catch (err) {
        updateStatus("Lỗi gửi Sheets nhưng CSV đã tải.");
    }
    isCrawling = false;
    document.getElementById("indeed-start-btn").disabled = false;
    chrome.storage.local.set({ isCrawling: false });
}

function exportCSV() {
    const headers = ["Company", "Title", "Link", "Salary", "Posted_Date", "Location", "Scroll_Step"];
    const rows = allJobs.map(j => 
        [j.company, j.title, j.link, j.salary, j.postedDate, j.location, j.page].map(v => `"${(v||"").toString().replace(/"/g, '""')}"`).join(",")
    );
    const csvContent = "\uFEFF" + [headers.join(","), ...rows].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    chrome.runtime.sendMessage({ action: "saveToCSV", url, filename: `Simplify_Jobs_${allJobs.length}.csv` });
}

// Khởi tạo
createPanel();

let lastUrl = location.href;
new MutationObserver(() => {
    if (location.href !== lastUrl) {
        lastUrl = location.href;
        createPanel();
    }
    if (!document.querySelector("#indeed-crawler-panel")) {
        createPanel();
    }
}).observe(document.body, { subtree: true, childList: true });

// Khôi phục dữ liệu cũ nếu có
chrome.storage.local.get(["allJobs", "maxPages"], data => {
    if (data.allJobs) {
        allJobs = data.allJobs;
        allJobs.forEach(j => {
            existingKeys.add(j.key);
            appendToTable(j);
        });
    }
    if (data.maxPages) {
        maxPages = data.maxPages;
        document.getElementById("max-pages-input").value = maxPages;
    }
});