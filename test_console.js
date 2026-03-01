const puppeteer = require('puppeteer');

(async () => {
    const browser = await puppeteer.launch();
    const page = await browser.newPage();

    page.on('console', msg => console.log('PAGE LOG:', msg.text()));
    page.on('pageerror', error => console.log('PAGE ERROR:', error.message));
    page.on('response', response => {
        if (!response.ok()) {
            console.log('FAILED RESPONSE:', response.url(), response.status());
        }
    });

    await page.goto('http://localhost:8080/index.html', { waitUntil: 'networkidle2' });

    console.log('Ready. Simulating clicks...');

    await page.evaluate(() => {
        // right click to open context menu
        document.documentElement.dispatchEvent(new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: false,
            view: window,
            button: 2,
            buttons: 0,
            clientX: 100,
            clientY: 100
        }));
    });

    await page.waitForTimeout(500);

    // Click einstellungen
    await page.evaluate(() => {
        document.getElementById('menu-settings').click();
    });

    await page.waitForTimeout(500);

    // Click show grid
    await page.evaluate(() => {
        const cb = document.getElementById('set-show-grid');
        cb.checked = false;
    });

    // Click BG Color trigger
    await page.evaluate(() => {
        document.getElementById('bg-color-trigger').click();
    });

    await page.waitForTimeout(500);

    // Try finding and clicking color red
    await page.evaluate(() => {
        // Find the palette and click a color swatch with red
        const swatches = document.querySelectorAll('.color-swatch');
        if (swatches.length > 0) {
            swatches[0].click(); // click first color
        } else {
            console.log("NO SWATCHES FOUND");
        }
    });

    await page.waitForTimeout(500);

    // Click save
    await page.evaluate(() => {
        document.querySelector('.settings-save-btn').click();
    });

    await page.waitForTimeout(500);

    await browser.close();
})();
