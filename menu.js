document.addEventListener('DOMContentLoaded', () => {
    // Shared State for Preferences
    const prefs = {
        defaultFontSizeNote: 20,
        defaultFontSizeResult: 20,
        defaultFontSizeText: 20,
        defaultFontSizeTitle: 20,
        resultBold: false,
        arrowSpacing: 150,
        flowArrowSpacing: 80,
        arrowScale: 1.0,
        lineColor: '#3b82f6',
        arrowColor: '#1f2937',
        showGrid: true,
        backgroundColor: '#f5f5f5',
        ...JSON.parse(localStorage.getItem('miro_prefs') || '{}')
    };
    // Migrate old settings: Force fonts to 20 if they were legacy values
    if (prefs.defaultFontSizeResult <= 14) prefs.defaultFontSizeResult = 20;
    if (prefs.defaultFontSizeTitle <= 14) prefs.defaultFontSizeTitle = 20;
    if (prefs.defaultFontSizeNote <= 13) prefs.defaultFontSizeNote = 20;
    if (prefs.defaultFontSizeText <= 13) prefs.defaultFontSizeText = 20;

    // UI Elements
    const contextMenu = document.createElement('div');
    contextMenu.className = 'context-menu';
    contextMenu.innerHTML = `
        <div class="menu-item" id="menu-settings">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
            Einstellungen
        </div>
        <div class="menu-separator"></div>
        <div class="menu-item" id="menu-save">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><polyline points="7 3 7 8 15 8"></polyline></svg>
            Projekt speichern
        </div>
        <div class="menu-separator" id="clone-separator" style="display:none;"></div>
        <div class="menu-item" id="menu-clone" style="display:none;">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
            Klonen (ohne Werte)
        </div>
        <div class="menu-separator" id="line-color-separator" style="display:none;"></div>
        <div class="menu-item" id="menu-line-color" style="display:none;">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14"></path></svg>
            Linienfarbe ändern
        </div>
        <div class="menu-item" id="menu-arrow-only-color" style="display:none;">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14M13 6l6 6-6 6"></path></svg>
            Pfeilfarbe ändern
        </div>
    `;
    document.body.appendChild(contextMenu);

    const overlay = document.createElement('div');
    overlay.className = 'settings-overlay';
    document.body.appendChild(overlay);

    const modal = document.createElement('div');
    modal.className = 'settings-modal';
    modal.innerHTML = `
        <div class="settings-header">
            <span>System-Einstellungen</span>
            <span class="close-modal">&times;</span>
        </div>
        
        <div class="settings-section">
            <div class="settings-title">Box-Standardwerte</div>
            <div class="settings-row">
                <span class="settings-label">Texthöhe Zahlenbox (px)</span>
                <input type="number" class="settings-input" id="set-font-note" value="${prefs.defaultFontSizeNote}">
            </div>
            <div class="settings-row">
                <span class="settings-label">Texthöhe Summenbox (px)</span>
                <input type="number" class="settings-input" id="set-font-result" value="${prefs.defaultFontSizeResult}">
            </div>
            <div class="settings-row">
                <span class="settings-label">Texthöhe Textbox (px)</span>
                <input type="number" class="settings-input" id="set-font-text" value="${prefs.defaultFontSizeText}">
            </div>
            <div class="settings-row">
                <span class="settings-label">Titelhöhe Summenbox (px)</span>
                <input type="number" class="settings-input" id="set-font-title" value="${prefs.defaultFontSizeTitle}">
            </div>
            <div class="settings-row">
                <span class="settings-label">Ergebnis Fett</span>
                <input type="checkbox" id="set-result-bold" ${prefs.resultBold ? 'checked' : ''}>
            </div>
            <div class="settings-row">
                <span class="settings-label">Karierter Hintergrund</span>
                <input type="checkbox" id="set-show-grid" ${prefs.showGrid !== false ? 'checked' : ''}>
            </div>
        </div>

        <div class="settings-section">
            <div class="settings-title">Verbindungen & Pfeile</div>
            <div class="settings-row">
                <span class="settings-label">Pfeil-Abstand Normal (px)</span>
                <input type="number" class="settings-input" id="set-arrow-spacing" value="${prefs.arrowSpacing}">
            </div>
            <div class="settings-row">
                <span class="settings-label">Pfeil-Abstand Flow (px)</span>
                <input type="number" class="settings-input" id="set-flow-spacing" value="${prefs.flowArrowSpacing}">
            </div>
            <div class="settings-row">
                <span class="settings-label">Pfeil-Größe (Faktor)</span>
                <input type="number" step="0.1" class="settings-input" id="set-arrow-scale" value="${prefs.arrowScale || 1.0}">
            </div>
            <div class="settings-row">
                <span class="settings-label">Hintergrund-Farbe</span>
                <div class="settings-color-trigger" id="bg-color-trigger" style="background-color: ${prefs.backgroundColor || '#f5f5f5'}; width: 40px; height: 20px; border: 1px solid #ccc; cursor: pointer; border-radius: 4px; box-shadow: 0 1px 3px rgba(0,0,0,0.1);"></div>
            </div>
            <div class="settings-row">
                <span class="settings-label">Linien-Farbe (Global)</span>
                <div class="settings-color-trigger" id="line-color-trigger" style="background-color: ${prefs.lineColor || '#3b82f6'}; width: 40px; height: 20px; border: 1px solid #ccc; cursor: pointer; border-radius: 4px; box-shadow: 0 1px 3px rgba(0,0,0,0.1);"></div>
            </div>
            <div class="settings-row">
                <span class="settings-label">Standard Pfeilfarbe</span>
                <div class="color-picker-trigger" id="arrow-color-trigger" style="background-color: ${prefs.arrowColor || '#1f2937'}; width: 40px; height: 20px; border: 1px solid #ccc; cursor: pointer; border-radius: 4px; box-shadow: 0 1px 3px rgba(0,0,0,0.1);"></div>
            </div>
        </div>

        <button class="settings-save-btn">Übernehmen & Speichern</button>
    `;
    document.body.appendChild(modal);

    // Logic
    window.addEventListener('contextmenu', (e) => {
        e.preventDefault();

        // Check if we clicked a board item (box)
        const boardItem = e.target.closest('.board-item');
        // Check if we clicked a connection line
        const connectionLine = e.target.closest('.connection-line') || e.target.closest('.connection-hit-area');

        const cloneMenuItem = document.getElementById('menu-clone');
        const cloneSeparator = document.getElementById('clone-separator');
        const lineColorMenuItem = document.getElementById('menu-line-color');
        const arrowColorMenuItem = document.getElementById('menu-arrow-only-color');
        const lineColorSeparator = document.getElementById('line-color-separator');

        if (boardItem) {
            cloneMenuItem.style.display = 'flex';
            cloneSeparator.style.display = 'block';
            cloneMenuItem.dataset.cloneId = boardItem.dataset.id;
        } else {
            cloneMenuItem.style.display = 'none';
            cloneSeparator.style.display = 'none';
        }

        if (connectionLine) {
            lineColorMenuItem.style.display = 'flex';
            arrowColorMenuItem.style.display = 'flex';
            lineColorSeparator.style.display = 'block';
        } else {
            lineColorMenuItem.style.display = 'none';
            arrowColorMenuItem.style.display = 'none';
            lineColorSeparator.style.display = 'none';
        }

        contextMenu.style.display = 'block';
        contextMenu.style.left = e.pageX + 'px';
        contextMenu.style.top = e.pageY + 'px';
    });

    window.addEventListener('click', () => {
        contextMenu.style.display = 'none';
    });

    document.getElementById('menu-settings').addEventListener('click', () => {
        overlay.style.display = 'block';
        modal.style.display = 'block';
    });

    document.getElementById('menu-save').addEventListener('click', () => {
        document.getElementById('save-board').click();
    });

    document.getElementById('menu-clone').addEventListener('click', () => {
        const id = document.getElementById('menu-clone').dataset.cloneId;
        if (id && window.cloneNodeToMouse) {
            window.cloneNodeToMouse(id);
        }
    });

    document.getElementById('menu-line-color').addEventListener('click', (e) => {
        if (window.showLineColorPicker) {
            window.showLineColorPicker(e.pageX, e.pageY, 'line');
        }
    });

    document.getElementById('menu-arrow-only-color').addEventListener('click', (e) => {
        if (window.showLineColorPicker) {
            window.showLineColorPicker(e.pageX, e.pageY, 'arrow');
        }
    });

    // Color Pickers for Settings
    document.getElementById('bg-color-trigger').addEventListener('click', (e) => {
        if (window.showSettingsColorPicker) {
            window.showSettingsColorPicker(e.target, 'backgroundColor', (color) => {
                prefs.backgroundColor = color;
                e.target.style.backgroundColor = color;
            });
        }
    });

    document.getElementById('line-color-trigger').addEventListener('click', (e) => {
        if (window.showSettingsColorPicker) {
            window.showSettingsColorPicker(e.target, 'lineColor', (color) => {
                prefs.lineColor = color;
                e.target.style.backgroundColor = color;
            });
        }
    });

    document.getElementById('arrow-color-trigger').addEventListener('click', (e) => {
        if (window.showSettingsColorPicker) {
            window.showSettingsColorPicker(e.target, 'arrowColor', (color) => {
                prefs.arrowColor = color;
                e.target.style.backgroundColor = color;
            });
        }
    });

    const closeAll = () => {
        overlay.style.display = 'none';
        modal.style.display = 'none';
    };

    overlay.onclick = closeAll;
    modal.querySelector('.close-modal').onclick = closeAll;

    modal.querySelector('.settings-save-btn').onclick = () => {
        // Update Prefs
        prefs.defaultFontSizeNote = parseInt(document.getElementById('set-font-note').value);
        prefs.defaultFontSizeResult = parseInt(document.getElementById('set-font-result').value);
        prefs.defaultFontSizeText = parseInt(document.getElementById('set-font-text').value);
        prefs.defaultFontSizeTitle = parseInt(document.getElementById('set-font-title').value);
        prefs.resultBold = document.getElementById('set-result-bold').checked;
        prefs.arrowSpacing = parseInt(document.getElementById('set-arrow-spacing').value);
        prefs.flowArrowSpacing = parseInt(document.getElementById('set-flow-spacing').value);
        prefs.arrowScale = parseFloat(document.getElementById('set-arrow-scale').value) || 1.0;
        prefs.showGrid = document.getElementById('set-show-grid').checked;
        // Colors are already updated via the triggers

        // Save to "separate file" (localStorage simulated as file)
        localStorage.setItem('miro_prefs', JSON.stringify(prefs));

        // Notify user or trigger updates if global state is accessible
        if (window.applyGlobalStyles) window.applyGlobalStyles(prefs);
        if (window.applyLineColors) window.applyLineColors(prefs);

        closeAll();
        // Optional: Manual refresh or message
        // alert('Einstellungen wurden gespeichert.');
    };

    // Export preferences to window for script.js to pick up
    window.miroPrefs = prefs;
});
