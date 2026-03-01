document.addEventListener('DOMContentLoaded', () => {
    const canvas = document.getElementById('canvas');
    const world = document.getElementById('world');
    const svgLayer = document.getElementById('connections-layer');

    // State
    const state = {
        zoom: 1,
        pan: { x: 0, y: 0 },
        isConnecting: false,
        nodes: {},
        edges: [],
        selectedIds: new Set(),
        connectSourceId: null,
        selectedEdge: null,
        draggingControlHandle: null,
        isFlowVisualized: false,
        showArrows: true,
        isSplineMode: false,
        selectedHandle: null, // { edge, index }
        isOrbitMode: false
    };

    let nextId = 1;
    let isDirty = false;
    let isDraggingCanvas = false;
    let isDraggingNodes = false;
    let dragStartPos = null;
    let dragOffsets = new Map();
    let pendingDeselectId = null;
    let didDragNodes = false;

    // Print Frame Drag State
    let isDraggingPrintFrame = false;
    let draggedPageId = null;
    let dragFrameStartPos = null;

    // --- Hover-Ctrl-Expand Mode ---
    let isCtrlPressed = false;
    let hoveredNodeId = null;

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Control' || e.key === 'Strg' || e.keyCode === 17 || e.code === 'ControlLeft' || e.code === 'ControlRight') {
            isCtrlPressed = true;
            updateAllBoxesCollapseState();
        }
    });
    document.addEventListener('keyup', (e) => {
        if (e.key === 'Control' || e.key === 'Strg' || e.keyCode === 17 || e.code === 'ControlLeft' || e.code === 'ControlRight') {
            isCtrlPressed = false;
            updateAllBoxesCollapseState();
        }
    });

    // Also check on window focus just in case keyup was missed while out of focus
    window.addEventListener('blur', () => {
        isCtrlPressed = false; // Safe fallback
        hoveredNodeId = null;
        updateAllBoxesCollapseState();
    });

    // --- CLONING STATE ---
    let cloningData = null;
    let ghostClone = null;

    window.cloneNodeToMouse = (nodeId) => {
        const source = state.nodes[nodeId];
        if (!source) return;

        // Collect current data (similar to serialization logic)
        let rowsData = [];
        if ((source.type === 'note' || source.type === 'subtract') && source.element.querySelector('.calc-rows-container')) {
            const rows = source.element.querySelectorAll('.calc-row');
            rowsData = Array.from(rows).map(row => {
                const labelInp = row.querySelector('.calc-label');
                const valInp = row.querySelector('.value-input');
                return {
                    label: labelInp.value,
                    value: 0, // CLEAR VALUE
                    bold: labelInp.style.fontWeight === 'bold',
                    italic: labelInp.style.fontStyle === 'italic',
                    fontSize: labelInp.style.fontSize,
                    color: labelInp.style.color
                };
            });
        } else if (source.type === 'text' && source.element.querySelector('.main-text-rows')) {
            const rows = source.element.querySelectorAll('.main-text-rows .text-row');
            rowsData = Array.from(rows).map(row => {
                const input = row.querySelector('.text-row-input');
                return {
                    text: '', // CLEAR TEXT
                    bold: input.style.fontWeight === 'bold',
                    italic: input.style.fontStyle === 'italic',
                    fontSize: input.style.fontSize,
                    color: input.style.color
                };
            });
        }

        let title = source.title;
        if (source.type === 'result') {
            const inp = source.element.querySelector('.result-title-input');
            if (inp) title = inp.value;
        }

        cloningData = {
            type: source.type,
            color: source.color,
            title: title,
            rowsData: rowsData,
            topRows: scrapeTextRows(source.element.querySelector('.top-text-rows')).map(r => ({ ...r, text: '' })),
            bottomRows: scrapeTextRows(source.element.querySelector('.bottom-text-rows')).map(r => ({ ...r, text: '' })),
            isCollapsed: source.isCollapsed
        };

        // Create visual ghost
        ghostClone = source.element.cloneNode(true);
        ghostClone.classList.add('ghost-clone');
        ghostClone.style.opacity = '0.5';
        ghostClone.style.pointerEvents = 'none';
        ghostClone.style.position = 'absolute';
        ghostClone.style.zIndex = '9999';
        world.appendChild(ghostClone);

        document.body.style.cursor = 'crosshair';
    };

    function cancelCloning() {
        if (ghostClone) ghostClone.remove();
        ghostClone = null;
        cloningData = null;
        document.body.style.cursor = 'default';
    }

    function startPlacingNewNode(type) {
        cancelCloning();
        cloningData = { type };

        // Create a ghost that looks like the new node
        ghostClone = document.createElement('div');
        ghostClone.className = `board-item ${type} ghost-clone`;
        ghostClone.style.width = '180px';
        ghostClone.style.height = '120px';
        ghostClone.style.backgroundColor = getDefaultColor(type);
        ghostClone.style.opacity = '0.6';
        ghostClone.style.pointerEvents = 'none';
        ghostClone.style.position = 'absolute';
        ghostClone.style.zIndex = '9999';
        ghostClone.style.border = '2px dashed #3b82f6';
        ghostClone.style.borderRadius = '8px';
        ghostClone.style.display = 'flex';
        ghostClone.style.alignItems = 'center';
        ghostClone.style.justifyContent = 'center';
        ghostClone.style.boxShadow = '0 10px 25px rgba(0,0,0,0.1)';

        const inner = document.createElement('div');
        inner.style.fontSize = '14px';
        inner.style.fontWeight = 'bold';
        inner.style.color = '#1e293b';
        inner.textContent = `Neue ${type === 'note' ? 'Zahlenbox' : type === 'subtract' ? 'Minusbox' : type === 'result' ? 'Summe' : 'Textbox'}`;
        ghostClone.appendChild(inner);

        world.appendChild(ghostClone);
        document.body.style.cursor = 'crosshair';
    }

    // --- PROACTIVE CTRL TRACKING ---
    // Keydown/KeyUp alone can be missed. Check ctrlKey on move for better reliability.
    document.addEventListener('mousemove', (e) => {
        if (e.ctrlKey !== isCtrlPressed) {
            isCtrlPressed = e.ctrlKey;
            updateAllBoxesCollapseState();
        }
    });

    function updateAllBoxesCollapseState() {
        let visualChange = false;
        Object.values(state.nodes).forEach(node => {
            const isHovered = (node.id === hoveredNodeId);
            const isFocused = node.element.contains(document.activeElement);

            // 1. Content Expansion (the actual rows/data)
            let manuallyShowing = (node.type === 'result' && node.isCollapsed === false) || (node.type === 'text');
            const isAutoExpanding = ((isHovered && isCtrlPressed) || isFocused);

            // Result rows show IF manually pinned OR auto-expanded
            const shouldShowContent = (manuallyShowing || isAutoExpanding);
            const currentlyOpen = !node.element.classList.contains('collapsed-mode');

            if (currentlyOpen !== shouldShowContent) {
                node.element.classList.toggle('collapsed-mode', !shouldShowContent);

                const toggle = node.element.querySelector('.result-collapse-toggle');
                if (toggle) {
                    toggle.classList.toggle('collapsed-toggle-active', !shouldShowContent);
                }
                visualChange = true;
            }

            // 2. Toolbar Expansion (buttons, delete, color picker)
            // USER REQUEST: Toolbar should NOT be pinned by the arrow toggle
            const shouldShowTools = isAutoExpanding;
            const toolsActive = node.element.classList.contains('tools-mode');

            if (toolsActive !== shouldShowTools) {
                node.element.classList.toggle('tools-mode', shouldShowTools);
            }
        });
        if (visualChange) updateLines();
    }

    // Call periodically or on relevant state changes to ensure focus tracking stays up to date
    document.addEventListener('focusin', updateAllBoxesCollapseState);
    document.addEventListener('focusout', () => {
        // Delay a bit to check document.activeElement correctly
        setTimeout(updateAllBoxesCollapseState, 10);
    });


    function generateId() { return `node_${nextId++}`; }
    function markDirty() { isDirty = true; }

    // Print State - Multi-Page Support
    const PRINT_FORMATS = {
        'A0': { width: 841, height: 1189 },
        'A1': { width: 594, height: 841 },
        'A2': { width: 420, height: 594 },
        'A3': { width: 297, height: 420 },
        'A4': { width: 210, height: 297 },
        'A5': { width: 148, height: 210 },
        'CUSTOM': { width: 210, height: 297 }
    };

    let printPagesVisible = false;
    let ghostModeEnabled = false;
    let nextPageId = 1;
    const printPages = [
        {
            id: 'page_1',
            format: 'A4',
            orientation: 'portrait',
            x: 500,
            y: 500,
            enabled: true,
            customWidth: 210,
            customHeight: 297,
            margins: { top: 10, right: 10, bottom: 10, left: 10 }
        }
    ];


    function getDefaultColor(type) {
        const colors = {
            'note': '#fef9c3',  // Yellow
            'text': '#dbeafe',  // Blue
            'result': '#d1fae5', // Green
            'subtract': '#fee2e2' // Red
        };
        return colors[type] || '#ffffff';
    }

    // ===========================
    // TOOLBAR EVENT HANDLERS
    // ===========================

    // ===========================
    // THEME & CONTRAST
    // ===========================
    function updateNodeTheme(nodeId, color) {
        const node = state.nodes[nodeId];
        if (!node || !node.element) return;

        let r, g, b;
        if (color.startsWith('#')) {
            let hex = color.slice(1);
            if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
            const val = parseInt(hex, 16);
            r = (val >> 16) & 255;
            g = (val >> 8) & 255;
            b = val & 255;
        } else if (color.startsWith('rgb')) {
            [r, g, b] = color.match(/\d+/g).map(Number);
        } else {
            // Default to light
            r = 255; g = 255; b = 255;
        }

        const brightness = (r * 299 + g * 587 + b * 114) / 1000;
        if (brightness < 128) {
            node.element.classList.add('dark-node');
        } else {
            node.element.classList.remove('dark-node');
        }

        // Specifically for the blue total color contrast
        if (brightness < 195) {
            node.element.classList.add('needs-light-total');
        } else {
            node.element.classList.remove('needs-light-total');
        }
    }

    function createColorPalette(onColorSelect, titleText) {
        const colorPalette = document.createElement('div');
        colorPalette.className = 'color-palette';
        colorPalette.style.display = 'none';

        const paletteTitle = document.createElement('div');
        paletteTitle.className = 'palette-title';
        paletteTitle.textContent = titleText;
        colorPalette.appendChild(paletteTitle);

        const designColors = [
            ['#000000', '#434343', '#5B9BD5', '#ED7D31', '#A5A5A5', '#FFC000', '#4472C4', '#70AD47'],
            ['#7F7F7F', '#C0C0C0', '#E7E6E6', '#D6DCE5', '#F4B183', '#DBDBDB', '#FFE699', '#FFE699'],
            ['#595959', '#7F7F7F', '#A5A5A5', '#B4C7E7', '#F8CBAD', '#C9C9C9', '#FFD966', '#C5E0B4'],
            ['#3F3F3F', '#525252', '#7F7F7F', '#8EAADB', '#F4B084', '#AEAEAE', '#FFD050', '#A8D08D'],
            ['#262626', '#3F3F3F', '#5B5B5B', '#2E75B5', '#C55A11', '#7B7B7B', '#BF8F00', '#538135'],
            ['#0D0D0D', '#1F1F1F', '#3F3F3F', '#1F4E78', '#833C0C', '#525252', '#806000', '#375623']
        ];

        const designGrid = document.createElement('div');
        designGrid.className = 'color-grid';
        designColors.forEach(row => {
            row.forEach(color => {
                const swatch = document.createElement('div');
                swatch.className = 'color-swatch';
                swatch.style.backgroundColor = color;
                swatch.onmousedown = (e) => e.preventDefault();
                swatch.onclick = (e) => {
                    e.stopPropagation();
                    onColorSelect(color);
                    colorPalette.style.display = 'none';
                    markDirty();
                };
                designGrid.appendChild(swatch);
            });
        });
        colorPalette.appendChild(designGrid);

        const standardTitle = document.createElement('div');
        standardTitle.className = 'palette-subtitle';
        standardTitle.textContent = 'STANDARDFARBEN';
        colorPalette.appendChild(standardTitle);

        const standardColors = ['#C00000', '#FF0000', '#FFC000', '#FFFF00', '#92D050', '#00B050', '#00B0F0', '#0070C0', '#002060', '#7030A0'];
        const standardGrid = document.createElement('div');
        standardGrid.className = 'color-grid standard';
        standardColors.forEach(color => {
            const swatch = document.createElement('div');
            swatch.className = 'color-swatch';
            swatch.style.backgroundColor = color;
            swatch.onmousedown = (e) => e.preventDefault();
            swatch.onclick = (e) => {
                e.stopPropagation();
                onColorSelect(color);
                colorPalette.style.display = 'none';
                markDirty();
            };
            standardGrid.appendChild(swatch);
        });
        colorPalette.appendChild(standardGrid);

        return colorPalette;
    }

    document.getElementById('add-note').addEventListener('click', () => startPlacingNewNode('note'));
    document.getElementById('add-subtract').addEventListener('click', () => startPlacingNewNode('subtract'));
    document.getElementById('add-text').addEventListener('click', () => startPlacingNewNode('text'));
    document.getElementById('add-result').addEventListener('click', () => startPlacingNewNode('result'));

    document.getElementById('tool-connect').addEventListener('click', () => {
        state.isConnecting = !state.isConnecting;
        document.getElementById('tool-connect').classList.toggle('active', state.isConnecting);
        document.body.classList.toggle('connecting-mode', state.isConnecting);

        if (state.isConnecting) {
            clearSelection();
            document.body.style.cursor = 'crosshair';
        } else {
            if (state.connectSourceId && state.nodes[state.connectSourceId]) {
                state.nodes[state.connectSourceId].element.style.outline = '';
            }
            state.connectSourceId = null;
            document.body.style.cursor = 'default';
        }
    });

    document.getElementById('toggle-flow').addEventListener('click', () => {
        state.isFlowVisualized = !state.isFlowVisualized;
        document.getElementById('toggle-flow').classList.toggle('active', state.isFlowVisualized);
        updateLineWeights();
        updateLines(); // Force re-render for new arrow design
    });

    document.getElementById('toggle-arrows').addEventListener('click', () => {
        state.showArrows = !state.showArrows;
        updateArrowVisibility();
        updateLines();
    });

    document.getElementById('toggle-splines').addEventListener('click', () => {
        state.isSplineMode = !state.isSplineMode;
        markDirty();
    });

    document.getElementById('toggle-orbit').addEventListener('click', () => {
        toggleOrbitMode();
    });


    function updateArrowVisibility() {
        const btn = document.getElementById('toggle-arrows');
        if (btn) btn.classList.toggle('active', state.showArrows);

        state.edges.forEach(edge => {
            if (edge.arrowContainer) {
                edge.arrowContainer.style.display = (state.showArrows) ? 'block' : 'none';
            }
        });
    }

    document.getElementById('clear-board').addEventListener('click', () => {
        if (confirm('Alles löschen?')) {
            Object.keys(state.nodes).forEach(id => removeNode(id));
            sessionStorage.removeItem('miro_session');
            isDirty = false;
        }
    });

    document.getElementById('clear-values').addEventListener('click', () => {
        // Double confirmation required
        if (!confirm('⚠️ Alle Zahlenwerte in allen Zahlenboxen löschen?\n\nDies setzt alle Werte auf 0 zurück.')) return;
        if (!confirm('⚠️ Wirklich alle Werte löschen?\n\nDieser Vorgang kann nicht rückgängig gemacht werden!')) return;

        let count = 0;
        Object.values(state.nodes).forEach(node => {
            if (node.type === 'text' || node.type === 'result') return;

            // Clear calc row value inputs (contentEditable spans)
            node.element.querySelectorAll('.value-input').forEach(inp => {
                inp.textContent = ''; // empty = shows placeholder '0'
                // Fire input event so recalculation triggers correctly
                inp.dispatchEvent(new Event('input', { bubbles: true }));
                count++;
            });

            // Clear regular number inputs if any
            node.element.querySelectorAll('input[type="number"]').forEach(inp => {
                inp.value = '0';
                inp.dispatchEvent(new Event('input', { bubbles: true }));
                count++;
            });
        });

        recalculate();
        markDirty();
        alert(`✅ ${count} Zahlenwert(e) wurden auf 0 zurückgesetzt.`);
    });

    document.getElementById('save-board').addEventListener('click', () => {
        const data = getSerializedData();
        const json = JSON.stringify(data, null, 2);
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'board.json';
        a.click();
        URL.revokeObjectURL(url);
        isDirty = false;
    });

    document.getElementById('load-board').addEventListener('click', () => {
        document.getElementById('file-input').click();
    });

    document.getElementById('file-input').addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (ev) => {
            try {
                const data = JSON.parse(ev.target.result);
                loadBoardData(data);
            } catch (err) {
                alert('Fehler beim Laden');
            }
        };
        reader.readAsText(file);
    });
    async function handleRefresh() {
        console.log('Refresh initiated');
        recalculate();
        // Wait two frames to ensure layout is settled
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                updateLines();
                updateAllPrintFrames();
                console.log('Refresh visual update complete');
            });
        });
    }

    // Apply global settings on startup
    setTimeout(() => {
        if (window.miroPrefs && window.applyGlobalStyles) {
            window.applyGlobalStyles(window.miroPrefs);
        }
    }, 200);



    window.applyLineColors = (prefs) => {
        // Just redraw everything with the new global prefs
        updateLines();
    };

    window.showLineColorPicker = (x, y, mode = 'line') => {
        if (!state.selectedEdge) return;

        const palette = createColorPalette((color) => {
            if (mode === 'line') {
                state.selectedEdge.lineColor = color;
            } else {
                state.selectedEdge.arrowColor = color;
            }
            updateLines();
            markDirty();
        }, mode === 'line' ? 'LINIENFARBE' : 'PFEILFARBE');

        palette.style.display = 'block';
        palette.style.position = 'fixed';
        palette.style.left = x + 'px';
        palette.style.top = y + 'px';
        palette.style.zIndex = '3000';
        document.body.appendChild(palette);

        const closePalette = () => {
            palette.remove();
            document.removeEventListener('mousedown', checkClick);
        };

        const checkClick = (e) => {
            if (!palette.contains(e.target)) closePalette();
        };

        setTimeout(() => document.addEventListener('mousedown', checkClick), 1);
    };

    window.showSettingsColorPicker = (triggerElement, prefKey, onSelect) => {
        const rect = triggerElement.getBoundingClientRect();

        const palette = createColorPalette((color) => {
            onSelect(color);
            // DO NOT updateLines here yet, wait for "Apply" btn in settings
            markDirty();
        }, 'STANDARD FARBE');

        palette.style.display = 'block';
        palette.style.position = 'fixed';
        palette.style.left = rect.left + 'px';
        palette.style.top = rect.bottom + 5 + 'px';
        palette.style.zIndex = '10000'; // High to be above modal
        document.body.appendChild(palette);

        const closePalette = () => {
            palette.remove();
            document.removeEventListener('mousedown', checkClick);
        };

        const checkClick = (e) => {
            if (!palette.contains(e.target) && e.target !== triggerElement) closePalette();
        };

        setTimeout(() => document.addEventListener('mousedown', checkClick), 1);
    };

    document.getElementById('refresh-board').addEventListener('click', handleRefresh);

    // Print Frame Event Handlers
    document.getElementById('toggle-print-frame').addEventListener('click', () => {
        printPagesVisible = !printPagesVisible;
        document.getElementById('toggle-print-frame').classList.toggle('active', printPagesVisible);
        document.getElementById('print-settings').classList.toggle('visible', printPagesVisible);
        updateAllPrintFrames();
    });

    document.getElementById('toggle-ghost-print').addEventListener('click', () => {
        ghostModeEnabled = !ghostModeEnabled;
        document.getElementById('toggle-ghost-print').classList.toggle('active', ghostModeEnabled);
        updateAllPrintFrames();
        markDirty();
    });

    document.getElementById('print-board').addEventListener('click', () => {
        if (!printPagesVisible && !ghostModeEnabled) {
            alert('Bitte aktivieren Sie zuerst den Druckbereich (⚙️ oder 🔳)');
            return;
        }
        printBoard();
    });

    document.getElementById('print-format').addEventListener('change', (e) => {
        printPages[0].format = e.target.value;
        document.getElementById('custom-size-inputs').style.display =
            (e.target.value === 'CUSTOM') ? 'block' : 'none';
        updateAllPrintFrames();
    });

    document.getElementById('orientation-portrait').addEventListener('click', () => {
        printPages[0].orientation = 'portrait';
        document.getElementById('orientation-portrait').classList.add('active');
        document.getElementById('orientation-landscape').classList.remove('active');
        updateAllPrintFrames();
    });

    document.getElementById('orientation-landscape').addEventListener('click', () => {
        printPages[0].orientation = 'landscape';
        document.getElementById('orientation-landscape').classList.add('active');
        document.getElementById('orientation-portrait').classList.remove('active');
        updateAllPrintFrames();
    });

    document.getElementById('custom-width').addEventListener('input', (e) => {
        printPages[0].customWidth = parseFloat(e.target.value) || 210;
        PRINT_FORMATS.CUSTOM.width = printPages[0].customWidth;
        updateAllPrintFrames();
    });

    document.getElementById('custom-height').addEventListener('input', (e) => {
        printPages[0].customHeight = parseFloat(e.target.value) || 297;
        PRINT_FORMATS.CUSTOM.height = printPages[0].customHeight;
        updateAllPrintFrames();
    });

    // Page Management Event Handlers
    document.getElementById('add-page-btn').addEventListener('click', () => {
        addNewPage();
    });

    document.getElementById('select-all-pages').addEventListener('change', (e) => {
        const checked = e.target.checked;
        printPages.forEach(page => page.enabled = checked);
        renderPagesList();
        updateAllPrintFrames();
        markDirty();
    });

    function addNewPage() {
        nextPageId++;
        const newPage = {
            id: `page_${nextPageId}`,
            format: 'A4',
            orientation: 'portrait',
            x: 500 + (printPages.length * 50),
            y: 500 + (printPages.length * 50),
            enabled: true,
            customWidth: 210,
            customHeight: 297,
            margins: { top: 10, right: 10, bottom: 10, left: 10 }
        };
        printPages.push(newPage);
        renderPagesList();
        updateAllPrintFrames();
        markDirty();
    }

    function deletePage(pageId) {
        if (printPages.length <= 1) {
            alert('Sie können nicht alle Seiten löschen!');
            return;
        }
        const index = printPages.findIndex(p => p.id === pageId);
        if (index !== -1) {
            printPages.splice(index, 1);
            renderPagesList();
            updateAllPrintFrames();
            markDirty();
        }
    }

    function renderPagesList() {
        const listContainer = document.getElementById('pages-list');
        listContainer.innerHTML = '';

        printPages.forEach((page, index) => {
            const item = document.createElement('div');
            item.className = 'page-item';
            item.dataset.pageId = page.id;

            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.className = 'page-item-checkbox';
            checkbox.checked = page.enabled;
            checkbox.addEventListener('change', (e) => {
                page.enabled = e.target.checked;
                updateAllPrintFrames();
                updateAllPagesCheckbox();
                markDirty();
            });

            const name = document.createElement('span');
            name.className = 'page-name';
            name.textContent = `Seite ${index + 1} (${page.format})`;

            const deleteBtn = document.createElement('button');
            deleteBtn.className = 'page-item-btn delete-page-btn';
            deleteBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" style="width:16px; height:16px;"><path d="M19 7L18.1327 19.1425C18.0579 20.1891 17.187 21 16.1378 21H7.86224C6.81296 21 5.94208 20.1891 5.86732 19.1425L5 7M10 11V17M14 11V17M15 7V4C15 3.44772 14.5523 3 14 3H10C9.44772 3 9 3.44772 9 4V7M4 7H20" stroke="#EF4444" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
            deleteBtn.title = 'Seite löschen';
            deleteBtn.addEventListener('click', () => deletePage(page.id));

            item.appendChild(checkbox);
            item.appendChild(name);
            item.appendChild(deleteBtn);

            // Margin Controls
            const marginLabel = document.createElement('div');
            marginLabel.className = 'margin-settings-label';
            marginLabel.textContent = 'Ränder (mm):';

            const borderlessBtn = document.createElement('button');
            borderlessBtn.className = 'borderless-btn';
            borderlessBtn.textContent = 'Randlos';
            borderlessBtn.title = 'Ränder auf 0 setzen';
            borderlessBtn.onclick = (e) => {
                e.stopPropagation();
                page.margins = { top: 0, right: 0, bottom: 0, left: 0 };
                renderPagesList();
                updateAllPrintFrames();
            };

            const labelRow = document.createElement('div');
            labelRow.className = 'margin-label-row';
            labelRow.appendChild(marginLabel);
            labelRow.appendChild(borderlessBtn);
            item.appendChild(labelRow);

            const marginGrid = document.createElement('div');
            marginGrid.className = 'margin-grid';

            ['top', 'right', 'bottom', 'left'].forEach(side => {
                const wrapper = document.createElement('div');
                wrapper.className = 'margin-input-wrapper';

                const label = document.createElement('span');
                label.textContent = side.charAt(0).toUpperCase();
                label.title = side;

                const input = document.createElement('input');
                input.type = 'number';
                input.className = 'margin-input';
                input.value = page.margins[side] || 0;
                input.min = 0;
                input.max = 100;

                input.addEventListener('change', (e) => {
                    page.margins[side] = parseInt(e.target.value) || 0;
                    updateAllPrintFrames();
                    markDirty();
                });

                wrapper.appendChild(label);
                wrapper.appendChild(input);
                marginGrid.appendChild(wrapper);
            });

            item.appendChild(marginGrid);
            listContainer.appendChild(item);
        });

        updateAllPagesCheckbox();
    }

    function updateAllPagesCheckbox() {
        const allChecked = printPages.every(p => p.enabled);
        const someChecked = printPages.some(p => p.enabled);
        const checkbox = document.getElementById('select-all-pages');
        checkbox.checked = allChecked;
        checkbox.indeterminate = someChecked && !allChecked;
    }

    // Initialize pages list
    renderPagesList();

    // ===========================
    // NODE CREATION
    // ===========================

    function createNodeAtCenter(type) {
        const screenX = window.innerWidth / 2;
        const screenY = window.innerHeight / 2;
        const x = screenX - state.pan.x - 100;
        const y = screenY - state.pan.y - 75;
        createNode(type, x, y);
    }

    function createNode(type, x, y, data = null) {
        const id = (data && data.id) ? data.id : generateId();

        // Safety: Ensure nextId is always higher than any existing ID
        const numericId = parseInt(id.split('_')[1]);
        if (!isNaN(numericId) && numericId >= nextId) {
            nextId = numericId + 1;
        }

        const element = document.createElement('div');
        element.classList.add('board-item', type);
        element.dataset.id = id;
        element.style.left = `${x}px`;
        element.style.top = `${y}px`;

        const createToolbar = (nodeId, scrollContainers) => {
            const toolbar = document.createElement('div');
            toolbar.className = 'node-toolbar';

            // New Toggle Button at the very beginning
            if (type === 'result') {
                const toggleBtn = document.createElement('button');
                toggleBtn.className = 'node-toggle-btn';
                toggleBtn.innerHTML = (data && data.isCollapsed) ? '▶' : '▼';
                toggleBtn.title = 'Inhalt ein/ausklappen';
                toggleBtn.onmousedown = (e) => e.preventDefault();
                toggleBtn.onclick = (e) => {
                    e.stopPropagation();
                    const node = state.nodes[nodeId];
                    node.isCollapsed = !node.isCollapsed;
                    toggleBtn.innerHTML = node.isCollapsed ? '▶' : '▼';
                    updateAllBoxesCollapseState();
                    markDirty();
                    updateLines();
                };
                toolbar.appendChild(toggleBtn);
                element.collapseToggle = toggleBtn;
            }

            const addTopBtn = document.createElement('button');
            addTopBtn.textContent = '+ Text Top';
            addTopBtn.onmousedown = (e) => e.preventDefault();
            addTopBtn.onclick = (e) => { e.stopPropagation(); addTextRow(scrollContainers.top, nodeId); };
            toolbar.appendChild(addTopBtn);

            if (type === 'note') {
                const addCalcBtn = document.createElement('button');
                addCalcBtn.textContent = '+ Calc';
                addCalcBtn.onmousedown = (e) => e.preventDefault();
                addCalcBtn.onclick = (e) => { e.stopPropagation(); addCalcRow(scrollContainers.main, nodeId); };
                toolbar.appendChild(addCalcBtn);
            }

            const addBottomBtn = document.createElement('button');
            addBottomBtn.textContent = '+ Text Bottom';
            addBottomBtn.onmousedown = (e) => e.preventDefault();
            addBottomBtn.onclick = (e) => { e.stopPropagation(); addTextRow(scrollContainers.bottom, nodeId); };
            toolbar.appendChild(addBottomBtn);

            const divider = document.createElement('div');
            divider.className = 'node-toolbar-divider';
            toolbar.appendChild(divider);

            const boldBtn = document.createElement('button');
            boldBtn.className = 'small-btn';
            boldBtn.textContent = 'F';
            boldBtn.title = 'Fett-Umschalter';
            boldBtn.onmousedown = (e) => e.preventDefault();
            boldBtn.onclick = (e) => {
                e.stopPropagation();
                const node = state.nodes[nodeId];
                if (node.lastFocusedInput) {
                    const current = node.lastFocusedInput.style.fontWeight;
                    const isNewBold = (current !== 'bold');
                    node.lastFocusedInput.style.fontWeight = isNewBold ? 'bold' : 'normal';

                    if (node.lastFocusedInput._miroStyleId) {
                        node.cellStyles = node.cellStyles || {};
                        node.cellStyles[node.lastFocusedInput._miroStyleId] = node.cellStyles[node.lastFocusedInput._miroStyleId] || {};
                        node.cellStyles[node.lastFocusedInput._miroStyleId].bold = isNewBold;
                    }
                    markDirty();
                }
            };
            toolbar.appendChild(boldBtn);

            const italicBtn = document.createElement('button');
            italicBtn.className = 'small-btn';
            italicBtn.textContent = 'K';
            italicBtn.title = 'Kursiv-Umschalter';
            italicBtn.onmousedown = (e) => e.preventDefault();
            italicBtn.onclick = (e) => {
                e.stopPropagation();
                const node = state.nodes[nodeId];
                if (node.lastFocusedInput) {
                    const current = node.lastFocusedInput.style.fontStyle;
                    const isNewItalic = (current !== 'italic');
                    node.lastFocusedInput.style.fontStyle = isNewItalic ? 'italic' : 'normal';

                    if (node.lastFocusedInput._miroStyleId) {
                        node.cellStyles = node.cellStyles || {};
                        node.cellStyles[node.lastFocusedInput._miroStyleId] = node.cellStyles[node.lastFocusedInput._miroStyleId] || {};
                        node.cellStyles[node.lastFocusedInput._miroStyleId].italic = isNewItalic;
                    }
                    markDirty();
                }
            };
            toolbar.appendChild(italicBtn);

            const sizeMinusBtn = document.createElement('button');
            sizeMinusBtn.className = 'small-btn';
            sizeMinusBtn.textContent = 'A-';
            sizeMinusBtn.onmousedown = (e) => e.preventDefault();
            sizeMinusBtn.onclick = (e) => {
                e.stopPropagation();
                const node = state.nodes[nodeId];
                if (node.lastFocusedInput) {
                    let size = parseInt(window.getComputedStyle(node.lastFocusedInput).fontSize);
                    size = Math.max(8, size - 1);
                    node.lastFocusedInput.style.fontSize = size + 'px';

                    if (node.lastFocusedInput._miroStyleId) {
                        node.cellStyles = node.cellStyles || {};
                        node.cellStyles[node.lastFocusedInput._miroStyleId] = node.cellStyles[node.lastFocusedInput._miroStyleId] || {};
                        node.cellStyles[node.lastFocusedInput._miroStyleId].fontSize = size + 'px';
                    }

                    const display = document.getElementById(`size-display-${nodeId}`);
                    if (display) display.textContent = size + 'px';
                    markDirty();
                }
            };
            toolbar.appendChild(sizeMinusBtn);

            const sizePlusBtn = document.createElement('button');
            sizePlusBtn.className = 'small-btn';
            sizePlusBtn.textContent = 'A+';
            sizePlusBtn.onmousedown = (e) => e.preventDefault();
            sizePlusBtn.onclick = (e) => {
                e.stopPropagation();
                const node = state.nodes[nodeId];
                if (node.lastFocusedInput) {
                    let size = parseInt(window.getComputedStyle(node.lastFocusedInput).fontSize);
                    size = Math.min(48, size + 1);
                    node.lastFocusedInput.style.fontSize = size + 'px';

                    if (node.lastFocusedInput._miroStyleId) {
                        node.cellStyles = node.cellStyles || {};
                        node.cellStyles[node.lastFocusedInput._miroStyleId] = node.cellStyles[node.lastFocusedInput._miroStyleId] || {};
                        node.cellStyles[node.lastFocusedInput._miroStyleId].fontSize = size + 'px';
                    }

                    const display = document.getElementById(`size-display-${nodeId}`);
                    if (display) display.textContent = size + 'px';
                    markDirty();
                }
            };
            toolbar.appendChild(sizePlusBtn);

            const sizeDisplay = document.createElement('span');
            sizeDisplay.className = 'size-display';
            sizeDisplay.textContent = '13px';
            sizeDisplay.id = `size-display-${nodeId}`;
            toolbar.appendChild(sizeDisplay);

            const resetBtn = document.createElement('button');
            resetBtn.className = 'small-btn';
            resetBtn.innerHTML = '&#8634;'; // Use HTML Entity for better visibility
            resetBtn.title = 'Formatierung dieser Zeile zurücksetzen';
            resetBtn.onmousedown = (e) => e.preventDefault();
            resetBtn.onclick = (e) => {
                e.stopPropagation();
                const node = state.nodes[nodeId];
                if (node.lastFocusedInput) {
                    if (!confirm('Formatierung dieser Zeile wirklich zurücksetzen?')) return;

                    // Determine default size based on type/element
                    let defSize = 12;
                    if (node.lastFocusedInput.classList.contains('result-title-input')) defSize = 14;
                    if (window.miroPrefs) {
                        if (node.type === 'result') {
                            if (node.lastFocusedInput.classList.contains('result-title-input')) defSize = window.miroPrefs.defaultFontSizeTitle;
                            else defSize = window.miroPrefs.defaultFontSizeResult;
                        } else {
                            defSize = window.miroPrefs.defaultFontSizeNote;
                        }
                    }

                    node.lastFocusedInput.style.fontSize = defSize + 'px';
                    node.lastFocusedInput.style.fontWeight = 'normal';
                    node.lastFocusedInput.style.fontStyle = 'normal';

                    // Clear style persistence for cells
                    if (node.lastFocusedInput._miroStyleId && node.cellStyles) {
                        delete node.cellStyles[node.lastFocusedInput._miroStyleId];
                    }

                    const display = document.getElementById(`size-display-${nodeId}`);
                    if (display) display.textContent = defSize + 'px';
                    markDirty();
                }
            };
            toolbar.appendChild(resetBtn);

            const divider2 = document.createElement('div');
            divider2.className = 'node-toolbar-divider';
            toolbar.appendChild(divider2);

            // Font Color Button
            const fontColorBtn = document.createElement('div');
            fontColorBtn.className = 'color-picker-btn font-color-picker';
            fontColorBtn.title = 'Schriftfarbe dieser Zeile';
            fontColorBtn.innerHTML = '<span style="display:flex; justify-content:center; align-items:center; height:100%; font-weight:bold; font-size:12px;">A</span>';
            fontColorBtn.onmousedown = (e) => e.preventDefault();

            const fontPalette = createColorPalette((color) => {
                const node = state.nodes[nodeId];
                if (node.lastFocusedInput) {
                    node.lastFocusedInput.style.setProperty('color', color, 'important');
                    if (node.lastFocusedInput._miroStyleId) {
                        node.cellStyles = node.cellStyles || {};
                        node.cellStyles[node.lastFocusedInput._miroStyleId] = node.cellStyles[node.lastFocusedInput._miroStyleId] || {};
                        node.cellStyles[node.lastFocusedInput._miroStyleId].color = color;
                    }
                    recalculate();
                    markDirty();
                }
            }, 'SCHRIFT-FARBEN');

            fontColorBtn.onclick = (e) => {
                e.stopPropagation();
                const isVisible = fontPalette.style.display === 'block';
                document.querySelectorAll('.color-palette').forEach(p => p.style.display = 'none');
                fontPalette.style.display = isVisible ? 'none' : 'block';
            };
            toolbar.appendChild(fontColorBtn);
            toolbar.appendChild(fontPalette);

            return toolbar;
        };

        state.nodes[id] = { id, type, element };

        if (type === 'note' || type === 'subtract' || type === 'result' || type === 'text') {
            const scrollContainers = {};

            // Top text row
            const topContainer = document.createElement('div');
            topContainer.className = 'text-rows-container top-text-rows';
            element.appendChild(topContainer);
            scrollContainers.top = topContainer;

            if (data && data.topRows && data.topRows.length > 0) {
                data.topRows.forEach(r => addTextRow(topContainer, id, r));
            } else if (type !== 'text') {
                addTextRow(topContainer, id);
            }

            if (type === 'note' || type === 'subtract') {
                const calcContainer = document.createElement('div');
                calcContainer.className = 'calc-rows-container';
                element.appendChild(calcContainer);
                scrollContainers.main = calcContainer;

                if (data && data.rowsData && data.rowsData.length > 0) {
                    data.rowsData.forEach(r => addCalcRow(calcContainer, id, r));
                } else {
                    addCalcRow(calcContainer, id);
                }
            } else if (type === 'result') {
                const titleInput = document.createElement('input');
                titleInput.className = 'result-title-input';
                titleInput.placeholder = 'Name...';
                titleInput.value = (data && data.title) ? data.title : 'Gesamt';
                if (window.miroPrefs) titleInput.style.fontSize = window.miroPrefs.defaultFontSizeTitle + 'px';

                titleInput.addEventListener('focus', () => {
                    const node = state.nodes[id];
                    if (node) {
                        node.lastFocusedInput = titleInput;
                        const display = document.getElementById(`size-display-${id}`);
                        if (display) display.textContent = window.getComputedStyle(titleInput).fontSize;
                    }
                });
                element.appendChild(titleInput);

                const rowsDiv = document.createElement('div');
                rowsDiv.className = 'result-rows';
                if (window.miroPrefs) rowsDiv.style.fontSize = window.miroPrefs.defaultFontSizeResult + 'px';
                rowsDiv.innerHTML = '<div style="opacity:0.5; font-style:italic;">Waiting...</div>';
                element.appendChild(rowsDiv);
                scrollContainers.main = rowsDiv;
            } else if (type === 'text') {
                const mainTextContainer = document.createElement('div');
                mainTextContainer.className = 'text-rows-container main-text-rows';
                element.appendChild(mainTextContainer);
                scrollContainers.main = mainTextContainer;

                if (data && data.rowsData && data.rowsData.length > 0) {
                    data.rowsData.forEach(r => addTextRow(mainTextContainer, id, r));
                } else if (data && data.text) {
                    data.text.split('\n').forEach(l => addTextRow(mainTextContainer, id, { text: l }));
                } else {
                    addTextRow(mainTextContainer, id);
                }
            }

            // Bottom text row container
            const bottomContainer = document.createElement('div');
            bottomContainer.className = 'text-rows-container bottom-text-rows';
            element.appendChild(bottomContainer);
            scrollContainers.bottom = bottomContainer;

            if (data && data.bottomRows && data.bottomRows.length > 0) {
                data.bottomRows.forEach(r => addTextRow(bottomContainer, id, r));
            }

            const toolbar = createToolbar(id, scrollContainers);
            element.appendChild(toolbar);
            element.toolbar = toolbar;

        } else {
            // Unhandled types
        }

        // Color picker button (custom palette)
        const colorBtn = document.createElement('div');
        colorBtn.className = 'color-picker-btn';
        colorBtn.title = 'Farbe ändern';
        colorBtn.style.backgroundColor = (data && data.color) ? data.color : getDefaultColor(type);

        const colorPalette = createColorPalette((color) => {
            element.style.backgroundColor = color;
            colorBtn.style.backgroundColor = color;
            state.nodes[id].color = color;
            updateNodeTheme(id, color);
            markDirty();
        }, 'DESIGNFARBEN');

        // Toggle palette
        colorBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const isVisible = colorPalette.style.display === 'block';
            // Close all other palettes
            document.querySelectorAll('.color-palette').forEach(p => p.style.display = 'none');
            colorPalette.style.display = isVisible ? 'none' : 'block';
        });

        colorBtn.addEventListener('mousedown', e => e.stopPropagation());

        // Decide where to put the color button
        if (element.toolbar) {
            element.toolbar.appendChild(colorBtn);
            element.toolbar.appendChild(colorPalette);
        } else {
            element.appendChild(colorBtn);
            element.appendChild(colorPalette);
        }

        // Close palette when clicking outside
        document.addEventListener('click', () => {
            colorPalette.style.display = 'none';
        });

        // Apply initial color and theme
        element.style.backgroundColor = colorBtn.style.backgroundColor;
        updateNodeTheme(id, colorBtn.style.backgroundColor);

        // Delete button
        const delBtn = document.createElement('button');
        delBtn.className = 'delete-btn';
        delBtn.innerHTML = '×';
        delBtn.onclick = (e) => { e.stopPropagation(); removeNode(id); };
        element.appendChild(delBtn);

        world.appendChild(element);

        state.nodes[id] = {
            id, type, element, x, y,
            value: (data ? data.value : 0),
            rowsData: (data && data.rowsData) ? data.rowsData : [],
            title: (data ? data.title : ''),
            text: (data ? data.text : ''),
            color: (data && data.color) ? data.color : getDefaultColor(type),
            matrixData: (data && data.matrixData) ? data.matrixData : null,
            columns: (data && data.columns) ? data.columns : [],
            totals: (data && data.totals) ? data.totals : {},
            lastFocusedInput: null,
            isCollapsed: (data && data.isCollapsed !== undefined) ? data.isCollapsed : true
        };

        // Event listeners
        element.addEventListener('mousedown', (e) => {
            // Connection Mode: Allow click anywhere on the box to connect
            // Safety: Skip if Shift is held (user might be trying to move a point near the box)
            if (state.isConnecting && !e.shiftKey) {
                e.stopPropagation();
                handleConnectionClick(id);
                return;
            }

            // Normal Mode: Prevent drag when clicking specific interactive elements
            if (e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT' || e.target.tagName === 'BUTTON') return;
            if (e.target.closest('.row-delete-btn') || e.target.closest('.node-toolbar') || e.target.closest('.text-rows-container')) {
                return; // Don't start drag
            }

            e.stopPropagation(); // Important: Stop canvas drag from firing
            handleNodeMouseDown(e, id);
        });

        // Hover listeners for Ctrl-Expansion
        element.addEventListener('mouseenter', (e) => {
            isCtrlPressed = e.ctrlKey;
            hoveredNodeId = id;
            updateAllBoxesCollapseState();
        });
        element.addEventListener('mouseleave', () => {
            if (hoveredNodeId === id) {
                hoveredNodeId = null;
                updateAllBoxesCollapseState();
            }
        });
        element.addEventListener('mouseover', (e) => {
            // Actively track as user moves across children in the box
            if (hoveredNodeId !== id || isCtrlPressed !== e.ctrlKey) {
                hoveredNodeId = id;
                isCtrlPressed = e.ctrlKey;
                updateAllBoxesCollapseState();
            }
        });

        // Initial state
        element.classList.add('collapsed-mode');
        element.classList.remove('tools-mode');

        // Observe node size changes to update connection lines
        const resizeObserver = new ResizeObserver(() => {
            updateLines();
        });
        resizeObserver.observe(element);

        markDirty();
        return id;
    }

    // ===========================
    // ADD TEXT ROW
    // ===========================

    function addTextRow(container, nodeId, data = null) {
        const row = document.createElement('div');
        row.className = 'text-row';

        const input = document.createElement('span');
        input.className = 'text-row-input';
        input.contentEditable = 'true';
        input.tabIndex = 0;
        input.style.display = 'inline-block';
        input.style.minWidth = '50px';
        input.style.cursor = 'text';

        if (data && data.text) input.textContent = data.text;
        else input.textContent = '';

        if (data && data.bold) input.style.fontWeight = 'bold';
        if (data && data.italic) input.style.fontStyle = 'italic';
        input._miroStyleId = `text_${Math.random().toString(36).substr(2, 9)}`;

        let defaultSize = 12;
        if (window.miroPrefs) {
            const node = state.nodes[nodeId];
            if (node && node.type === 'text') defaultSize = window.miroPrefs.defaultFontSizeText;
            else defaultSize = window.miroPrefs.defaultFontSizeNote;
        }
        input.style.fontSize = (data && data.fontSize) ? data.fontSize : (defaultSize + 'px');
        if (data && (data.color || data.textColor)) {
            input.style.setProperty('color', data.color || data.textColor, 'important');
        }

        const delBtn = document.createElement('div');
        delBtn.className = 'row-delete-btn';
        delBtn.innerHTML = '×';
        delBtn.addEventListener('mousedown', e => { e.stopPropagation(); e.preventDefault(); });
        delBtn.onclick = (e) => { e.stopPropagation(); row.remove(); };

        input.addEventListener('input', () => {
            if (nodeId && state.nodes[nodeId]) {
                recalculate();
                markDirty();
            }
        });

        input.addEventListener('mousedown', e => e.stopPropagation());
        input.addEventListener('focus', () => {
            if (state.nodes[nodeId]) {
                state.nodes[nodeId].lastFocusedInput = input;
                const display = document.getElementById(`size-display-${nodeId}`);
                if (display) display.textContent = window.getComputedStyle(input).fontSize;
            }
        });

        row.appendChild(input);
        row.appendChild(delBtn);
        container.appendChild(row);
    }

    // ===========================
    // ADD CALC ROW
    // ===========================

    function addCalcRow(container, nodeId, data = null) {
        const rows = container.querySelectorAll('.calc-row');
        const index = rows.length + 1;

        const row = document.createElement('div');
        row.className = 'calc-row';

        // Index removed as requested

        const labelInput = document.createElement('input');
        labelInput.className = 'calc-label';
        labelInput.placeholder = 'Label';
        if (data && data.label) labelInput.value = data.label;
        if (data && data.bold) labelInput.style.fontWeight = 'bold'; // Restore boldness if saved
        if (data && data.italic) labelInput.style.fontStyle = 'italic'; // Restore italics if saved
        if (data && data.color) labelInput.style.setProperty('color', data.color, 'important');

        const defaultSize = (window.miroPrefs) ? window.miroPrefs.defaultFontSizeNote : 12;
        labelInput.style.fontSize = (data && data.fontSize) ? data.fontSize : (defaultSize + 'px');
        if (data && data.color) labelInput.style.color = data.color;

        labelInput.addEventListener('input', () => updateNodeCalculation(nodeId));
        labelInput.addEventListener('focus', () => {
            if (state.nodes[nodeId]) {
                state.nodes[nodeId].lastFocusedInput = labelInput;
                const display = document.getElementById(`size-display-${nodeId}`);
                if (display) display.textContent = window.getComputedStyle(labelInput).fontSize;
            }
        });

        const valInput = document.createElement('span');
        valInput.className = 'value-input';
        valInput.contentEditable = 'true';
        valInput.tabIndex = 0;
        valInput.style.display = 'inline-block';
        valInput.style.minWidth = '40px';
        valInput.style.cursor = 'text';

        // Set value: empty if zero/undefined (show placeholder), otherwise restore actual value
        const savedVal = (data && data.value !== undefined) ? String(data.value) : '';
        if (savedVal === '' || savedVal === '0' || savedVal === '0.0') {
            valInput.textContent = '';
            valInput.classList.add('is-empty');
        } else {
            valInput.textContent = savedVal;
            valInput.classList.remove('is-empty');
        }
        valInput.dataset.placeholder = '0';

        const defaultSizeValue = (window.miroPrefs) ? window.miroPrefs.defaultFontSizeNote : 12;
        valInput.style.fontSize = (data && data.fontSize) ? data.fontSize : (defaultSizeValue + 'px');

        // Restore styles if saved
        if (data && data.bold) valInput.style.fontWeight = 'bold';
        if (data && data.italic) valInput.style.fontStyle = 'italic';
        if (data && data.color) valInput.style.setProperty('color', data.color, 'important');
        valInput._miroStyleId = `val_${index}`;

        const updatePlaceholder = () => {
            if (valInput.textContent.trim() === '') {
                valInput.classList.add('is-empty');
            } else {
                valInput.classList.remove('is-empty');
            }
        };

        valInput.addEventListener('input', () => {
            updatePlaceholder();
            updateNodeCalculation(nodeId);
        });
        valInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                valInput.blur();
            }
        });
        valInput.addEventListener('focus', () => {
            if (state.nodes[nodeId]) {
                state.nodes[nodeId].lastFocusedInput = valInput;
                const display = document.getElementById(`size-display-${nodeId}`);
                if (display) display.textContent = window.getComputedStyle(valInput).fontSize;
            }
        });

        const delBtn = document.createElement('div');
        delBtn.className = 'row-delete-btn';
        delBtn.innerHTML = '×';
        delBtn.addEventListener('mousedown', e => { e.stopPropagation(); e.preventDefault(); });
        delBtn.onclick = (e) => {
            e.stopPropagation();
            row.remove();
            updateNodeCalculation(nodeId);
        };

        labelInput.addEventListener('mousedown', e => e.stopPropagation());
        valInput.addEventListener('mousedown', e => e.stopPropagation());

        const node = state.nodes[nodeId];
        if (node && node.type === 'subtract') {
            const minus = document.createElement('span');
            minus.textContent = '-';
            minus.className = 'fixed-minus';
            row.appendChild(labelInput);
            row.appendChild(minus);
            row.appendChild(valInput);
        } else {
            row.appendChild(labelInput);
            row.appendChild(valInput);
        }
        row.appendChild(delBtn);
        container.appendChild(row);
    }

    function updateRowIndices(container) {
        // Function no longer needed but kept empty or removed
    }

    // ===========================
    // CONNECTIONS
    // ===========================

    function ensureLogicalDirection(id1, id2) {
        const n1 = state.nodes[id1];
        const n2 = state.nodes[id2];
        if (!n1 || !n2) return { fromId: id1, toId: id2 };

        // RULE: Positive Source (note) -> Accumulator (result)
        if (n1.type === 'note' && n2.type === 'result') return { fromId: id1, toId: id2 };
        if (n2.type === 'note' && n1.type === 'result') return { fromId: id2, toId: id1 };

        // RULE: Accumulator (result) -> Negative Source (subtract)
        // (Arrow direction requested by user: Sum to Subtract)
        if (n1.type === 'result' && n2.type === 'subtract') return { fromId: id1, toId: id2 };
        if (n2.type === 'result' && n1.type === 'subtract') return { fromId: id2, toId: id1 };

        // DEFAULT: Keep as drawn
        return { fromId: id1, toId: id2 };
    }

    function handleConnectionClick(nodeId) {
        if (!state.connectSourceId) {
            state.connectSourceId = nodeId;
            state.nodes[nodeId].element.classList.add('connection-source');

            // Create Visual Preview Line
            const previewLine = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            previewLine.id = 'connection-preview-line';
            previewLine.setAttribute('stroke', '#3b82f6');
            previewLine.setAttribute('stroke-width', '2');
            previewLine.setAttribute('stroke-dasharray', '5,5');
            previewLine.setAttribute('fill', 'none');
            previewLine.style.pointerEvents = 'none';
            document.getElementById('connections-layer').appendChild(previewLine);
        } else {
            // Clicked same node? -> Cancel current attempt
            if (state.connectSourceId === nodeId) {
                cleanupConnectionProcess();
                return;
            }

            // Clicked different node -> Attempt connection
            if (state.nodes[state.connectSourceId] && state.nodes[nodeId]) {
                const sourceId = state.connectSourceId; // Save ID because cleanup clears it
                cleanupConnectionProcess(); // Clear UI immediately for responsiveness

                const { fromId, toId } = ensureLogicalDirection(sourceId, nodeId);

                const exists = state.edges.some(e => e.fromId === fromId && e.toId === toId);
                if (!exists) {
                    createEdge(fromId, toId);
                }
                recalculate();
            }
        }
    }

    function cleanupConnectionProcess() {
        if (state.connectSourceId && state.nodes[state.connectSourceId]) {
            state.nodes[state.connectSourceId].element.classList.remove('connection-source');
        }
        state.connectSourceId = null;
        state.isConnecting = false;

        const previewLine = document.getElementById('connection-preview-line');
        if (previewLine) previewLine.remove();

        document.getElementById('tool-connect').classList.remove('active');
        document.body.classList.remove('connecting-mode');
        document.body.style.cursor = 'default';
    }

    function createEdge(fromId, toId) {
        // Double check direction during creation (also for loaded data)
        const logical = ensureLogicalDirection(fromId, toId);
        fromId = logical.fromId;
        toId = logical.toId;

        const edge = {
            fromId,
            toId,
            controlOffsets: [{ x: 0, y: 0 }], // Array of manual points
            lineColor: null, // Individual override
            arrowColor: null  // Individual override
        };
        state.edges.push(edge);

        const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        line.classList.add('connection-line');
        edge.lineElement = line;

        // --- ARROW CONTAINER ---
        const arrowContainer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        arrowContainer.style.pointerEvents = 'none';
        arrowContainer.style.display = state.showArrows ? 'block' : 'none';
        edge.arrowContainer = arrowContainer;

        // Add invisible wider path for easier clicking
        const hitArea = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        hitArea.classList.add('connection-hit-area');
        hitArea.setAttribute('stroke', 'transparent');
        hitArea.setAttribute('stroke-width', '20');
        hitArea.setAttribute('fill', 'none');
        hitArea.style.pointerEvents = 'stroke';
        hitArea.style.cursor = 'pointer';
        edge.hitArea = hitArea;

        // --- HANDLES ---
        const createHandle = (type) => {
            const h = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
            h.setAttribute('r', '6');
            h.setAttribute('fill', '#3b82f6');
            h.setAttribute('stroke', 'white');
            h.setAttribute('stroke-width', '2');
            h.style.cursor = 'move';
            h.style.display = 'none'; // Initially hidden
            h.style.pointerEvents = 'all';
            h.dataset.type = type; // 'start', 'mid', 'end'
            // Prevent event propagation during creation to avoid immediate drag issues
            h.addEventListener('mousedown', (e) => e.stopPropagation());
            return h;
        };

        const startHandle = createHandle('start');
        const endHandle = createHandle('end');
        edge.midHandles = []; // Managed per update

        edge.handles = { start: startHandle, end: endHandle };

        // Append elements to SVG
        const svgLayer = document.getElementById('connections-layer');
        // Re-ordering for better stacking: hitArea at bottom, then line, then arrow, then handles
        svgLayer.appendChild(hitArea);
        svgLayer.appendChild(line);
        svgLayer.appendChild(arrowContainer);
        svgLayer.appendChild(startHandle);
        svgLayer.appendChild(endHandle);

        // Selection Logic
        const selectLineHandler = (e) => {
            e.stopPropagation();
            if (state.selectedEdge) {
                state.selectedEdge.lineElement.classList.remove('selected-line');
                if (state.selectedEdge.handles) {
                    state.selectedEdge.handles.start.style.display = 'none';
                    state.selectedEdge.handles.end.style.display = 'none';
                }
                if (state.selectedEdge.midHandles) {
                    state.selectedEdge.midHandles.forEach(h => h.style.display = 'none');
                }
            }
            clearSelection();
            state.selectedEdge = edge;
            line.classList.add('selected-line');

            startHandle.style.display = 'block';
            endHandle.style.display = 'block';
            if (edge.midHandles) {
                edge.midHandles.forEach(h => h.style.display = 'block');
            }
        };

        line.addEventListener('click', selectLineHandler);
        hitArea.addEventListener('click', selectLineHandler);

        // Drag Logic for Handles
        const setupHandleDrag = (handle, type) => {
            handle.addEventListener('mousedown', (e) => {
                if (!e.shiftKey) return; // Only drag if Shift is held as requested
                e.preventDefault();
                e.stopPropagation();
                let isDragging = true;
                handle.setAttribute('fill', '#2563eb'); // Darker blue when dragging

                // Create a temporary ghost line for visual feedback if needed?
                // For now, realtime update is better.

                const onMouseMove = (ev) => {
                    if (!isDragging) return;
                    // convert client coordinates to SVG coordinates
                    const svgRect = document.getElementById('connections-layer').getBoundingClientRect();
                    // Use scaling factor if implemented, assuming state.scale and state.pan exist
                    const rawX = (ev.clientX - state.pan.x) / state.zoom;
                    const rawY = (ev.clientY - state.pan.y) / state.zoom;

                    if (type === 'mid') {
                        const fromNode = state.nodes[edge.fromId];
                        const toNode = state.nodes[edge.toId];
                        if (fromNode && toNode) {
                            // Calculate midpoint of the straight line
                            const cx = (fromNode.x + fromNode.element.offsetWidth / 2 + toNode.x + toNode.element.offsetWidth / 2) / 2;
                            const cy = (fromNode.y + fromNode.element.offsetHeight / 2 + toNode.y + toNode.element.offsetHeight / 2) / 2;
                            edge.controlOffsets[0].x = rawX - cx;
                            edge.controlOffsets[0].y = rawY - cy;
                            updateLines();
                        }
                    } else if (type === 'start' || type === 'end') {
                        // Just move the visual handle?
                        // No, we want to visually detach looking for a new node.
                        // But updateLines forces handle position based on connected nodes.
                        // So we must temporarily override updateLines logic OR allow edge to have "floating" coordinates.

                        // Hack: temporarily set edge.tempStart/tempEnd
                        if (type === 'start') edge.tempStart = { x: rawX, y: rawY };
                        if (type === 'end') edge.tempEnd = { x: rawX, y: rawY };
                        updateLines();
                    }
                };

                const onMouseUp = (ev) => {
                    if (!isDragging) return;
                    isDragging = false;
                    handle.setAttribute('fill', '#3b82f6'); // Restore color
                    document.removeEventListener('mousemove', onMouseMove);
                    document.removeEventListener('mouseup', onMouseUp);

                    // Re-link attempt
                    if (type === 'start' || type === 'end') {
                        // Geometric Hit Test (Ignores z-index/layers)
                        let hitNodeId = null;
                        const mx = ev.clientX;
                        const my = ev.clientY;

                        for (const id in state.nodes) {
                            const node = state.nodes[id];
                            const rect = node.element.getBoundingClientRect();
                            // Check if mouse is inside node rect
                            if (mx >= rect.left && mx <= rect.right && my >= rect.top && my <= rect.bottom) {
                                hitNodeId = id;
                                break;
                            }
                        }

                        if (hitNodeId) {
                            const nodeId = hitNodeId;
                            // Prevent start==end
                            let newFrom = edge.fromId;
                            let newTo = edge.toId;
                            if (type === 'start' && nodeId !== edge.toId) {
                                newFrom = nodeId;
                            } else if (type === 'end' && nodeId !== edge.fromId) {
                                newTo = nodeId;
                            }

                            // Apply logical direction correction
                            const logical = ensureLogicalDirection(newFrom, newTo);
                            edge.fromId = logical.fromId;
                            edge.toId = logical.toId;
                        }

                        // Clear temps
                        delete edge.tempStart;
                        delete edge.tempEnd;
                        updateLines();
                        recalculate(); // Update values immediately after re-linking!
                        markDirty();
                    }
                    // Auto-deselect to hide handles after any edit (mid or start/end)
                    clearSelection();
                };

                document.addEventListener('mousemove', onMouseMove);
                document.addEventListener('mouseup', onMouseUp);
            });
        };

        setupHandleDrag(startHandle, 'start');
        setupHandleDrag(endHandle, 'end');

        svgLayer.appendChild(hitArea);
        svgLayer.appendChild(line);
        // Handles must be on top
        svgLayer.appendChild(startHandle);
        svgLayer.appendChild(endHandle);

        updateLines();
        markDirty();
    }

    function getRectIntersection(rect, cx, cy, tx, ty, inset = 0) {
        // Calculate intersection point between center and target on rectangle edge
        const dx = tx - cx;
        const dy = ty - cy;

        if (dx === 0 && dy === 0) return { x: cx, y: cy };

        const w = Math.max(0, rect.width / 2 - inset);
        const h = Math.max(0, rect.height / 2 - inset);

        // Calculate parametric t for each edge
        const t_values = [];
        if (dx !== 0) {
            t_values.push(Math.abs(w / dx));
        }
        if (dy !== 0) {
            t_values.push(Math.abs(h / dy));
        }

        const t = Math.min(...t_values);

        return {
            x: cx + dx * t,
            y: cy + dy * t
        };
    }

    function updateLines() {
        state.edges.forEach(edge => {
            const fromNode = state.nodes[edge.fromId];
            const toNode = state.nodes[edge.toId];

            if (!fromNode && !edge.tempStart) return;
            if (!toNode && !edge.tempEnd) return;

            // Centers
            let fcx, fcy, fromRect;
            if (edge.tempStart) {
                fcx = edge.tempStart.x; fcy = edge.tempStart.y;
                fromRect = { width: 0, height: 0 };
            } else {
                fcx = fromNode.x + fromNode.element.offsetWidth / 2;
                fcy = fromNode.y + fromNode.element.offsetHeight / 2;
                fromRect = { width: fromNode.element.offsetWidth, height: fromNode.element.offsetHeight };
            }

            let tcx, tcy, toRect;
            if (edge.tempEnd) {
                tcx = edge.tempEnd.x; tcy = edge.tempEnd.y;
                toRect = { width: 0, height: 0 };
            } else {
                tcx = toNode.x + toNode.element.offsetWidth / 2;
                tcy = toNode.y + toNode.element.offsetHeight / 2;
                toRect = { width: toNode.element.offsetWidth, height: toNode.element.offsetHeight };
            }

            // Calculate points
            const n = edge.controlOffsets ? edge.controlOffsets.length : 1;
            const pts = [];
            for (let i = 0; i < n; i++) {
                const ratio = (i + 1) / (n + 1);
                const bx = fcx + (tcx - fcx) * ratio;
                const by = fcy + (tcy - fcy) * ratio;
                const off = (edge.controlOffsets && edge.controlOffsets[i]) ? edge.controlOffsets[i] : (edge.controlOffset || { x: 0, y: 0 });
                pts.push({ x: bx + off.x, y: by + off.y });
            }

            const inset = state.isFlowVisualized ? 15 : 0; // Set to 0 to ensure tip touches board-item edge
            const fromIntersect = edge.tempStart ? { x: fcx, y: fcy } : getRectIntersection(fromRect, fcx, fcy, pts[0].x, pts[0].y, inset);
            const toIntersect = edge.tempEnd ? { x: tcx, y: tcy } : getRectIntersection(toRect, tcx, tcy, pts[n - 1].x, pts[n - 1].y, inset);

            const x1 = fromIntersect.x, y1 = fromIntersect.y;
            const x2 = toIntersect.x, y2 = toIntersect.y;

            let path;
            if (state.isSplineMode) {
                const all = [{ x: x1, y: y1 }, ...pts, { x: x2, y: y2 }];
                if (all.length === 3) {
                    // Classic 1-point Spline (S-Curve look)
                    const [p0, p1, p2] = all;
                    const cp1x = p0.x + (p1.x - p0.x) * 0.8;
                    const cp1y = p0.y + (p1.y - p0.y) * 0.2;
                    const cp2x = p2.x - (p2.x - p1.x) * 0.8;
                    const cp2y = p2.y - (p2.y - p1.y) * 0.2;
                    path = `M ${p0.x} ${p0.y} C ${cp1x} ${cp1y} ${cp2x} ${cp2y} ${p2.x} ${p2.y}`;
                } else {
                    // Multi-point Spline (Chained Quadratic)
                    path = `M ${all[0].x} ${all[0].y}`;
                    // Special start: curve from start to midpoint of first two points
                    const midStart = { x: (all[0].x + all[1].x) / 2, y: (all[0].y + all[1].y) / 2 };
                    path += ` L ${midStart.x} ${midStart.y}`;

                    for (let i = 1; i < all.length - 1; i++) {
                        const pCurrent = all[i];
                        const pNext = all[i + 1];
                        const midNext = { x: (pCurrent.x + pNext.x) / 2, y: (pCurrent.y + pNext.y) / 2 };
                        path += ` Q ${pCurrent.x} ${pCurrent.y} ${midNext.x} ${midNext.y}`;
                    }
                    path += ` L ${all[all.length - 1].x} ${all[all.length - 1].y}`;
                }
            } else {
                path = `M ${x1} ${y1}`;
                pts.forEach(p => path += ` L ${p.x} ${p.y}`);
                path += ` L ${x2} ${y2}`;
            }

            edge.lineElement.setAttribute('d', path);
            if (edge.hitArea) edge.hitArea.setAttribute('d', path);

            // Apply color
            const globalLineColor = (window.miroPrefs && window.miroPrefs.lineColor) ? window.miroPrefs.lineColor : '#3b82f6';
            const finalLineColor = edge.lineColor || globalLineColor;
            edge.lineElement.setAttribute('stroke', finalLineColor);

            // Manage mid-handles pool
            if (!edge.midHandles) edge.midHandles = [];
            while (edge.midHandles.length < n) {
                const idx = edge.midHandles.length;
                const h = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
                h.setAttribute('r', '6'); h.setAttribute('fill', '#3b82f6');
                h.setAttribute('stroke', 'white'); h.setAttribute('stroke-width', '2');
                h.style.cursor = 'move'; h.style.pointerEvents = 'all';
                h.style.display = (state.selectedEdge === edge) ? 'block' : 'none';

                h.addEventListener('mousedown', (e) => {
                    if (!e.shiftKey) {
                        e.stopPropagation();
                        state.selectedHandle = { edge, index: idx, type: 'mid' };
                        edge.midHandles.forEach(mh => mh.setAttribute('stroke', 'white'));
                        h.setAttribute('stroke', '#ef4444');
                        return;
                    }
                    e.preventDefault(); e.stopPropagation();
                    let isDragging = true; h.setAttribute('fill', '#2563eb');
                    const move = (ev) => {
                        const rawX = (ev.clientX - state.pan.x) / state.zoom;
                        const rawY = (ev.clientY - state.pan.y) / state.zoom;
                        const ratio = (idx + 1) / (n + 1);
                        const bx = fcx + (tcx - fcx) * ratio;
                        const by = fcy + (tcy - fcy) * ratio;
                        edge.controlOffsets[idx].x = rawX - bx;
                        edge.controlOffsets[idx].y = rawY - by;
                        updateLines();
                    };
                    const up = () => {
                        isDragging = false; h.setAttribute('fill', '#3b82f6');
                        document.removeEventListener('mousemove', move);
                        document.removeEventListener('mouseup', up);
                        markDirty();
                    };
                    document.addEventListener('mousemove', move);
                    document.addEventListener('mouseup', up);
                });
                document.getElementById('connections-layer').appendChild(h);
                edge.midHandles.push(h);
            }
            while (edge.midHandles.length > n) edge.midHandles.pop().remove();

            // Sync positions
            edge.handles.start.setAttribute('cx', x1); edge.handles.start.setAttribute('cy', y1);
            edge.handles.end.setAttribute('cx', x2); edge.handles.end.setAttribute('cy', y2);
            edge.midHandles.forEach((h, i) => {
                h.setAttribute('cx', pts[i].x); h.setAttribute('cy', pts[i].y);
                h.setAttribute('stroke', (state.selectedHandle && state.selectedHandle.edge === edge && state.selectedHandle.index === i) ? '#ef4444' : 'white');
                h.style.display = (state.selectedEdge === edge) ? 'block' : 'none';
            });

            // Ensure arrow container is on top of the line in the DOM
            if (edge.arrowContainer && edge.arrowContainer.parentNode) {
                edge.arrowContainer.parentNode.appendChild(edge.arrowContainer);
            }

            // Update Arrows
            if (edge.arrowContainer && state.showArrows) {
                edge.arrowContainer.innerHTML = '';
                const pathLen = edge.lineElement.getTotalLength() || 0;

                let effectiveLen = pathLen;
                if (effectiveLen <= 0) {
                    effectiveLen = Math.sqrt(Math.pow(x2 - x1, 2) + Math.pow(y2 - y1, 2));
                }

                if (effectiveLen > 20) {
                    const weight = edge.currentWeight || 2;
                    const prefScale = (window.miroPrefs && window.miroPrefs.arrowScale) ? window.miroPrefs.arrowScale : 1.0;
                    const scale = (state.isFlowVisualized ? (1 + (weight / 25)) : 1) * prefScale;

                    const baseSpacing = (window.miroPrefs && window.miroPrefs.arrowSpacing) ? window.miroPrefs.arrowSpacing : 200;
                    const flowSpacing = (window.miroPrefs && window.miroPrefs.flowArrowSpacing) ? window.miroPrefs.flowArrowSpacing : 90;

                    const step = state.isFlowVisualized ? flowSpacing : baseSpacing;
                    const margin = 100; // Increased to 100px so arrows don't sit too close to nodes

                    const availableLen = effectiveLen - 2 * margin;
                    // Only draw arrows if the line is long enough to have a gap
                    const count = availableLen > 0 ? Math.max(1, Math.floor(availableLen / step)) : 0;

                    if (count > 0) {
                        const actualStep = count > 1 ? availableLen / (count - 1) : 0;

                        for (let i = 0; i < count; i++) {
                            // If one arrow: center. If multiple: spread between margins.
                            const d = count > 1 ? (margin + i * actualStep) : (effectiveLen / 2);

                            // Extra safety check
                            if (d < margin - 5 || d > effectiveLen - margin + 5) continue;

                            let pos, angle;
                            try {
                                if (pathLen > 0) {
                                    pos = edge.lineElement.getPointAtLength(d);
                                    const pNext = edge.lineElement.getPointAtLength(Math.min(pathLen, d + 1));
                                    angle = Math.atan2(pNext.y - pos.y, pNext.x - pos.x) * 180 / Math.PI;
                                } else {
                                    const t = d / effectiveLen;
                                    pos = { x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t };
                                    angle = Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI;
                                }
                            } catch (e) { continue; }

                            if (state.isFlowVisualized) {
                                // NEW DESIGN: SOLID Triple Chevron (so it blocks the line underneath)
                                const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
                                g.setAttribute('transform', `translate(${pos.x}, ${pos.y}) rotate(${angle}) scale(${scale})`);

                                const globalArrowColor = (window.miroPrefs && window.miroPrefs.arrowColor) ? window.miroPrefs.arrowColor : '#1f2937';
                                const finalArrowColor = edge.arrowColor || globalArrowColor;

                                // Arrow-head shape: aerodynamic filled triangle-ish
                                const createChevronPart = (offset) => {
                                    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
                                    p.setAttribute('d', `M ${-6 + offset} -5 L 4 0 L ${-6 + offset} 5 L ${-2 + offset} 0 Z`);

                                    // If user specifically picked a color, use it. Otherwise, white is a good default for flow contrast.
                                    // But user asked for "farb anpassung gilt auch", so we prioritize their setting.
                                    p.setAttribute('fill', (edge.arrowColor || (window.miroPrefs && window.miroPrefs.arrowColor !== '#1f2937')) ? finalArrowColor : 'white');
                                    p.setAttribute('opacity', '0.9');
                                    return p;
                                };

                                g.appendChild(createChevronPart(-4));
                                g.appendChild(createChevronPart(3));

                                edge.arrowContainer.appendChild(g);
                            } else {
                                const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'path');
                                arrow.setAttribute('d', 'M -8 -5 L 8 0 L -8 5 Z');

                                const globalArrowColor = (window.miroPrefs && window.miroPrefs.arrowColor) ? window.miroPrefs.arrowColor : '#1f2937';
                                const finalArrowColor = edge.arrowColor || globalArrowColor;

                                arrow.setAttribute('fill', finalArrowColor);
                                arrow.setAttribute('stroke', 'white');
                                arrow.setAttribute('stroke-width', '1');
                                arrow.setAttribute('transform', `translate(${pos.x}, ${pos.y}) rotate(${angle}) scale(${scale})`);
                                edge.arrowContainer.appendChild(arrow);
                            }
                            if (count === 1 && i === 0) break; // Only one arrow centered
                        }
                    }
                }
            }
        });
    }

    // ===========================
    // RECALCULATE (MATRIX VIEW)
    // ===========================

    function recalculate() {
        const resultNodes = Object.values(state.nodes).filter(n => n.type === 'result');
        // We continue even if no result nodes to update note data and line weights

        let hasChanged = true;
        let iterations = 0;
        const maxIterations = 10;

        while (hasChanged && iterations < maxIterations) {
            hasChanged = false;
            iterations++;

            const aggregations = {};

            // Force update data for all note / subtract nodes to ensure latest values are grabbed
            Object.values(state.nodes).forEach(n => {
                if (n.type === 'note' || n.type === 'subtract') {
                    const rows = n.element.querySelectorAll('.calc-row');
                    n.rowsData = Array.from(rows).map(row => {
                        const lbl = row.querySelector('.calc-label');
                        const valInp = row.querySelector('.value-input');
                        return {
                            label: lbl.value,
                            value: parseFloat(valInp.textContent.replace(',', '.')) || 0,
                            bold: lbl.style.fontWeight === 'bold',
                            italic: lbl.style.fontStyle === 'italic',
                            fontSize: lbl.style.fontSize
                        };
                    });
                }
            });

            state.edges.forEach(edge => {
                const fromNode = state.nodes[edge.fromId];
                const toNode = state.nodes[edge.toId];
                if (!fromNode || !toNode) return;

                let source = null;
                let target = null;

                // Support both directions, primarily targeting Result nodes as accumulators
                if (toNode.type === 'result') {
                    source = fromNode;
                    target = toNode;
                } else if (fromNode.type === 'result' && toNode.type === 'subtract') {
                    // Arrow from Sum to Subtract: treat Subtract as a negative source for the Sum
                    source = toNode;
                    target = fromNode;
                }

                if (source && target && target.type === 'result') {
                    const tid = target.id;
                    if (!aggregations[tid]) {
                        aggregations[tid] = { columns: new Set(), rows: {} };
                    }

                    let sourceName = `Node ${source.id}`;
                    if (source.type === 'result') {
                        const resTitle = source.element.querySelector('.result-title-input');
                        if (resTitle && resTitle.value.trim()) sourceName = resTitle.value.trim();
                    } else {
                        // Standard source name lookup from top text row
                        const topRow = source.element.querySelector('.top-text-rows .text-row-input');
                        const valText = topRow ? (topRow.tagName === 'SPAN' ? topRow.textContent.trim() : topRow.value.trim()) : '';
                        if (valText) sourceName = valText;
                        else if (source.title) sourceName = source.title;
                    }

                    if (!aggregations[tid].rows[sourceName]) {
                        aggregations[tid].rows[sourceName] = {};
                    }

                    if (source.type === 'result' && source.totals) {
                        Object.entries(source.totals).forEach(([label, val]) => {
                            aggregations[tid].columns.add(label);
                            if (!aggregations[tid].rows[sourceName][label]) aggregations[tid].rows[sourceName][label] = 0;
                            aggregations[tid].rows[sourceName][label] += val;
                        });
                    } else if (source.rowsData && source.rowsData.length > 0) {
                        source.rowsData.forEach(item => {
                            const label = item.label ? item.label.trim() : 'Uncategorized';
                            if (label) {
                                aggregations[tid].columns.add(label);
                                if (!aggregations[tid].rows[sourceName][label]) aggregations[tid].rows[sourceName][label] = 0;
                                // Negate if source is a subtract node
                                const val = (source.type === 'subtract') ? -item.value : item.value;
                                aggregations[tid].rows[sourceName][label] += val;
                            }
                        });
                    }
                }
            });

            resultNodes.forEach(r => {
                const agg = aggregations[r.id];
                let newTotal = 0;
                let finalTotals = {};
                let matrixData = {};
                let columns = [];

                if (agg) {
                    columns = Array.from(agg.columns).sort();
                    columns.forEach(col => finalTotals[col] = 0);

                    Object.entries(agg.rows).forEach(([src, data]) => {
                        columns.forEach(col => {
                            const val = data[col] || 0;
                            finalTotals[col] += val;
                        });
                    });

                    Object.values(finalTotals).forEach(v => newTotal += v);
                    matrixData = agg.rows;
                }

                if (Math.abs(r.value - newTotal) > 0.001) {
                    r.value = newTotal;
                    hasChanged = true;
                }

                const newJson = JSON.stringify({ rows: matrixData, cols: columns, totals: finalTotals });
                const oldJson = JSON.stringify({ rows: r.matrixData, cols: r.columns, totals: r.totals });
                if (newJson !== oldJson) {
                    r.matrixData = matrixData;
                    r.columns = columns;
                    r.totals = finalTotals;
                    r.rowsData = Object.entries(finalTotals).map(([k, v]) => ({ label: k, value: v }));
                    hasChanged = true;
                }

                // Render
                const rowsDiv = r.element.querySelector('.result-rows');
                rowsDiv.innerHTML = '';

                if (agg && columns.length > 0) {
                    // Helper to create focusable table cell
                    const createTableCell = (content, align = 'left', styleKey, useHTML = false) => {
                        const span = document.createElement('span');
                        if (useHTML) span.innerHTML = content;
                        else span.textContent = content;
                        span.style.textAlign = align;
                        span.tabIndex = 0; // Make focusable
                        span.style.cursor = 'text';
                        span.style.outline = 'none';
                        span._miroStyleId = styleKey;

                        // Apply stored styles
                        if (r.cellStyles && r.cellStyles[styleKey]) {
                            const s = r.cellStyles[styleKey];
                            if (s.bold) span.style.fontWeight = 'bold';
                            if (s.italic) span.style.fontStyle = 'italic';
                            if (s.fontSize) span.style.fontSize = s.fontSize;
                            if (s.color) span.style.setProperty('color', s.color, 'important');
                        }

                        span.addEventListener('focus', () => {
                            r.lastFocusedInput = span;
                            const display = document.getElementById(`size-display-${r.id}`);
                            if (display) {
                                display.textContent = window.getComputedStyle(span).fontSize;
                            }
                        });
                        return span;
                    };

                    const headerRow = document.createElement('div');
                    headerRow.className = 'result-row-item result-header';
                    headerRow.style.display = 'grid';
                    headerRow.style.gridTemplateColumns = `1.2fr repeat(${columns.length}, 1fr)`;
                    headerRow.style.position = 'relative';

                    const sourceHeader = createTableCell('Quelle', 'left', 'header_source');
                    headerRow.appendChild(sourceHeader);

                    columns.forEach(col => {
                        const match = col.match(/^(.+?)\s*(\[.+\])$/);
                        let headerHTML = col;
                        let isHTML = false;
                        if (match) {
                            headerHTML = `<div>${match[1]}</div><div style="font-size:10px; opacity:0.7;">${match[2]}</div>`;
                            isHTML = true;
                        }
                        const headerCell = createTableCell(headerHTML, 'right', `header_col_${col}`, isHTML);
                        if (isHTML) headerCell.style.lineHeight = '1.2';
                        headerRow.appendChild(headerCell);
                    });
                    rowsDiv.appendChild(headerRow);

                    const tableBody = document.createElement('div');
                    tableBody.className = 'result-table-body';

                    Object.entries(agg.rows).forEach(([src, data]) => {
                        const row = document.createElement('div');
                        row.className = 'result-row-item';
                        row.style.display = 'grid';
                        row.style.gridTemplateColumns = `1.2fr repeat(${columns.length}, 1fr)`;

                        // Source Name Cell
                        row.appendChild(createTableCell(src, 'left', `row_${src}`));

                        columns.forEach(col => {
                            const val = data[col];
                            const valText = (val !== undefined && val !== null) ? val.toFixed(2) : '-';
                            row.appendChild(createTableCell(valText, 'right', `val_${src}_${col}`));
                        });
                        tableBody.appendChild(row);
                    });

                    const totalRow = document.createElement('div');
                    totalRow.className = 'result-row-item result-grand-total';
                    totalRow.style.display = 'grid';
                    totalRow.style.gridTemplateColumns = `1.2fr repeat(${columns.length}, 1fr)`;

                    totalRow.appendChild(createTableCell('∑ Summe', 'left', 'footer_label'));

                    let grandTotal = 0;
                    columns.forEach(col => {
                        const val = finalTotals[col];
                        totalRow.appendChild(createTableCell(val.toFixed(2), 'right', `footer_val_${col}`));
                        grandTotal += val;
                    });
                    tableBody.appendChild(totalRow);

                    // Optional: Final Grand Total spanning everything
                    const finalTotalRow = document.createElement('div');
                    finalTotalRow.style.marginTop = '10px';
                    finalTotalRow.style.paddingTop = '8px';
                    finalTotalRow.style.borderTop = '3px double #3b82f6';
                    finalTotalRow.style.textAlign = 'right';
                    finalTotalRow.style.display = 'flex';
                    finalTotalRow.style.justifyContent = 'flex-end';
                    finalTotalRow.style.alignItems = 'center';
                    finalTotalRow.style.gap = '10px';

                    const finalLabel = createTableCell('GESAMT:', 'right', 'final_total_label');
                    const isGlobalBold = (window.miroPrefs && window.miroPrefs.resultBold);
                    finalLabel.style.fontWeight = isGlobalBold ? '900' : 'normal';
                    finalLabel.style.fontSize = (window.miroPrefs?.defaultFontSizeResult || 20) + 'px';

                    const finalValue = createTableCell(grandTotal.toFixed(2), 'right', 'final_total_value');
                    finalValue.style.fontWeight = isGlobalBold ? '900' : 'normal';
                    finalValue.style.fontSize = (window.miroPrefs?.defaultFontSizeResult || 20) + 'px';
                    const manualColor = (r.cellStyles && r.cellStyles['final_total_value'] && r.cellStyles['final_total_value'].color);
                    if (manualColor) {
                        finalValue.style.setProperty('color', manualColor, 'important');
                    } else {
                        finalValue.style.color = r.element.classList.contains('needs-light-total') ? '#FFFFFF' : '#2563eb';
                    }

                    finalTotalRow.appendChild(finalLabel);
                    finalTotalRow.appendChild(finalValue);
                    // tableBody.appendChild(finalTotalRow); // Moved outside for visibility

                    rowsDiv.appendChild(tableBody);
                    rowsDiv.appendChild(finalTotalRow); // Always visible
                } else {
                    rowsDiv.innerHTML = '<div style="opacity:0.5; font-style:italic;">Waiting...</div>';
                }
            });
        }

        // Update connection lines - with a slight delay to allow layout to settle
        requestAnimationFrame(() => {
            updateLines();
            updateLineWeights();
        });
    }

    function updateLineWeights() {
        // ... previous marker code removed ...

        // 1. Determine the maximum flow (value) currently on the board
        let maxFlowValue = 0;
        state.edges.forEach(edge => {
            const val = Math.abs(getNodeTotalValue(edge.fromId));
            if (val > maxFlowValue) maxFlowValue = val;
        });

        // Prevention for division by zero
        if (maxFlowValue <= 0) maxFlowValue = 1;

        state.edges.forEach(edge => {
            if (!state.isFlowVisualized) {
                edge.lineElement.style.strokeWidth = '';
                edge.lineElement.style.stroke = '';
                return;
            }

            const fromNode = state.nodes[edge.fromId];
            if (!fromNode) return;

            const val = getNodeTotalValue(fromNode.id);

            // Proportional scaling using square root for better dynamic range
            if (state.isFlowVisualized && maxFlowValue > 0) {
                const flow = Math.abs(getNodeTotalValue(edge.fromId));
                const ratio = flow / maxFlowValue;
                const minW = 2;
                const maxW = 20;
                const w = minW + (maxW - minW) * ratio;
                edge.lineElement.style.strokeWidth = `${w}px`;

                const globalLineColor = (window.miroPrefs && window.miroPrefs.lineColor) ? window.miroPrefs.lineColor : '#3b82f6';
                const finalLineColor = edge.lineColor || globalLineColor;
                edge.lineElement.style.stroke = finalLineColor;

                edge.currentWeight = w;
            } else {
                edge.currentWeight = 2;
            }
        });

        // 2. Add 3D effect to nodes based on their value
        let maxNodeValue = 0;
        Object.values(state.nodes).forEach(node => {
            const val = Math.abs(getNodeTotalValue(node.id));
            if (val > maxNodeValue) maxNodeValue = val;
        });
        if (maxNodeValue <= 0) maxNodeValue = 1;

        Object.values(state.nodes).forEach(node => {
            if (!state.isFlowVisualized && !node.element.dataset.is3dActive) {
                return; // Nothing to change
            }

            if (!state.isFlowVisualized || node.type === 'text') {
                node.element.style.boxShadow = '';
                node.element.style.transform = '';
                node.element.dataset.is3dActive = '';
                return;
            }

            let rawVal = getNodeTotalValue(node.id);
            let val = Math.abs(rawVal);
            const ratio = val / maxNodeValue;

            // COLOR LOGIC: Get RGB for darker shadows
            const baseColor = node.color || '#ffffff';
            let r = 200, g = 200, b = 200;
            if (baseColor.startsWith('#')) {
                let hex = baseColor.slice(1);
                if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
                const ival = parseInt(hex, 16);
                r = (ival >> 16) & 255; g = (ival >> 8) & 255; b = ival & 255;
            } else {
                const match = baseColor.match(/\d+/g);
                if (match) [r, g, b] = match.map(Number);
            }
            // Create a darker variant for shadows (50% brightness)
            const shadowR = Math.floor(r * 0.4);
            const shadowG = Math.floor(g * 0.4);
            const shadowB = Math.floor(b * 0.4);

            let shadows = [];

            if (rawVal < 0) {
                // "THE INFINITY MIRROR" - Darker version of node color
                const depthSteps = 10;
                const baseRim = 10;
                const dynamicFrame = Math.round(ratio * 50);
                const totalPadding = baseRim + dynamicFrame;

                node.element.style.padding = `${totalPadding}px`;

                // Outer-most rim shadow
                shadows.push(`inset 0 0 0px ${dynamicFrame / 2}px rgba(${shadowR},${shadowG},${shadowB},0.3)`);

                for (let i = 1; i <= depthSteps; i++) {
                    const stepSpread = (dynamicFrame / 2) + (i * (ratio * 8));
                    const blur = i * 5;
                    const opacity = 0.4 * (1 - (i / (depthSteps + 1)));
                    shadows.push(`inset 0 0 ${blur}px ${stepSpread}px rgba(${shadowR},${shadowG},${shadowB},${opacity})`);
                }

                shadows.push(`inset 0 0 20px ${baseColor}`);
                node.element.style.boxShadow = shadows.join(', ');
                const scale = 1 - (0.15 * ratio);
                node.element.style.transform = `scale(${scale})`;
            } else {
                // Return padding to normal for positive skyscrapers
                node.element.style.padding = '12px';

                // "THE SKYSCRAPER" - Rising high above the board
                const height = Math.round(4 + (40 * ratio));
                for (let i = 1; i <= height; i++) {
                    const alpha = 0.2 + (0.3 * (i / height));
                    shadows.push(`${i}px ${i}px 0px rgba(${shadowR}, ${shadowG}, ${shadowB}, ${alpha})`);
                }
                shadows.push(`${height + 5}px ${height + 10}px 15px rgba(0, 0, 0, 0.3)`);
                node.element.style.boxShadow = shadows.join(', ');
                node.element.style.transform = `translate(-${height}px, -${height}px)`;
            }

            node.element.dataset.is3dActive = 'true';
        });
    }

    function getNodeTotalValue(nodeId) {
        const node = state.nodes[nodeId];
        if (!node) return 0;
        if (node.type === 'result') return node.value || 0;
        if (node.type === 'note' && node.rowsData) {
            return node.rowsData.reduce((sum, row) => sum + (row.value || 0), 0);
        }
        if (node.type === 'subtract' && node.rowsData) {
            return -node.rowsData.reduce((sum, row) => sum + (row.value || 0), 0);
        }
        return 0;
    }

    function updateNodeCalculation(nodeId) {
        const node = state.nodes[nodeId];
        if (!node || (node.type !== 'note' && node.type !== 'subtract')) return;

        let rowsData = [];
        if (node.element.querySelector('.calc-rows-container')) {
            const rows = node.element.querySelectorAll('.calc-row');
            rows.forEach(row => {
                const labelInp = row.querySelector('.calc-label');
                const label = labelInp.value;
                const valEl = row.querySelector('.value-input');

                // Sanitize: remove any minus signs the user might have typed manually
                let valText = valEl.textContent.trim().replace(',', '.');
                if (valText.includes('-')) {
                    valText = valText.replace(/-/g, '');
                    valEl.textContent = valText; // Update UI to remove manual minus
                }

                const val = parseFloat(valText) || 0;
                rowsData.push({
                    label,
                    value: val,
                    bold: valEl.style.fontWeight === 'bold',
                    italic: valEl.style.fontStyle === 'italic',
                    fontSize: valEl.style.fontSize,
                    color: labelInp.style.color // Also save color
                });
            });
        }

        node.rowsData = rowsData;
        recalculate();
        markDirty();
    }

    // ===========================
    // INTERACTION
    // ===========================

    function handleNodeMouseDown(e, id) {
        // Now allowed even with print settings open, handled by handles

        const isSelected = state.selectedIds.has(id);
        pendingDeselectId = null;
        didDragNodes = false;
        dragStartPos = { x: e.clientX, y: e.clientY };

        if (e.shiftKey) {
            if (isSelected) {
                state.selectedIds.delete(id);
                state.nodes[id].element.classList.remove('selected');
                return;
            } else {
                state.selectedIds.add(id);
                state.nodes[id].element.classList.add('selected');
            }
        } else {
            if (!isSelected) {
                clearSelection();
                state.selectedIds.add(id);
                state.nodes[id].element.classList.add('selected');
            } else {
                pendingDeselectId = id;
            }
        }

        startDraggingNodes(e);
    }

    function startDraggingNodes(e) {
        isDraggingNodes = true;
        dragOffsets.clear();

        const mouseWorldX = (e.clientX - state.pan.x) / state.zoom;
        const mouseWorldY = (e.clientY - state.pan.y) / state.zoom;

        state.selectedIds.forEach(id => {
            const node = state.nodes[id];
            node.element.classList.add('dragging');
            const offsetX = mouseWorldX - node.x;
            const offsetY = mouseWorldY - node.y;
            dragOffsets.set(id, { offsetX, offsetY });
        });
    }

    function clearSelection() {
        state.selectedIds.forEach(id => {
            if (state.nodes[id]) state.nodes[id].element.classList.remove('selected');
        });
        state.selectedIds.clear();

        if (state.selectedEdge) {
            state.selectedEdge.lineElement.classList.remove('selected-line');
            // Hide handles
            if (state.selectedEdge.handles) {
                Object.values(state.selectedEdge.handles).forEach(h => h.style.display = 'none');
            }
            state.selectedEdge = null;
        }
    }

    function selectAll() {
        Object.keys(state.nodes).forEach(id => {
            state.selectedIds.add(id);
            state.nodes[id].element.classList.add('selected');
        });
    }


    function removeNode(id) {
        if (!state.nodes[id]) return;
        
        // Zuerst alle zugehörigen Edges aus dem DOM entfernen
        state.edges = state.edges.filter(e => {
            if (e.fromId === id || e.toId === id) {
                try {
                    if (e.lineElement) e.lineElement.remove();
                    if (e.hitArea) e.hitArea.remove();
                    if (e.arrowContainer) e.arrowContainer.remove();
                    if (e.handles) {
                        Object.values(e.handles).forEach(h => {
                            if (h) h.remove();
                        });
                    }
                    if (e.midHandles) {
                        e.midHandles.forEach(h => {
                            if (h) h.remove();
                        });
                    }
                } catch (err) {
                    console.warn('Fehler beim Entfernen von Edge-Elementen:', err);
                }
                return false;
            }
            return true;
        });
        
        // Dann den Node selbst entfernen
        state.nodes[id].element.remove();
        delete state.nodes[id];
        state.selectedIds.delete(id);
        
        recalculate();
        markDirty();
    }

    // ===========================
    // MOUSE EVENTS
    // ===========================

    document.addEventListener('mousemove', (e) => {
        // Priority 0: Print Frame Dragging
        if (isDraggingPrintFrame) {
            e.preventDefault();
            const dx = e.clientX - dragFrameStartPos.x;
            const dy = e.clientY - dragFrameStartPos.y;

            const page = printPages.find(p => p.id === draggedPageId);
            if (page) {
                page.x = dragFrameStartOffset.x + dx;
                page.y = dragFrameStartOffset.y + dy;
                updateAllPrintFrames();
            }
            return;
        }

        // Priority 1: Control handle dragging (only when Shift is held)
        if (state.draggingControlHandle) {
            const dx = e.clientX - state.draggingControlHandle.startX;
            const dy = e.clientY - state.draggingControlHandle.startY;
            state.draggingControlHandle.edge.controlOffset.x = state.draggingControlHandle.offsetX + dx;
            state.draggingControlHandle.edge.controlOffset.y = state.draggingControlHandle.offsetY + dy;
            updateLines();
            markDirty();
        }
        // Priority 2: Node dragging (blocked if Shift is pressed)
        else if (isDraggingNodes && !e.shiftKey) {
            didDragNodes = true;
            const mouseWorldX = (e.clientX - state.pan.x) / state.zoom;
            const mouseWorldY = (e.clientY - state.pan.y) / state.zoom;

            state.selectedIds.forEach(id => {
                const node = state.nodes[id];
                const offset = dragOffsets.get(id);
                node.x = mouseWorldX - offset.offsetX;
                node.y = mouseWorldY - offset.offsetY;
                node.element.style.left = `${node.x}px`;
                node.element.style.top = `${node.y}px`;
            });

            updateLines();
        }
        // Priority 3: Canvas dragging (blocked if Shift is pressed)
        else if (isDraggingCanvas && !e.shiftKey) {
            state.pan.x = e.clientX - dragStartPos.x;
            state.pan.y = e.clientY - dragStartPos.y;
            updateWorldTransform();
        }

        // Priority 4: Connection Preview update
        if (state.connectSourceId) {
            const worldX = (e.clientX - state.pan.x) / state.zoom;
            const worldY = (e.clientY - state.pan.y) / state.zoom;
            const source = state.nodes[state.connectSourceId];
            if (source) {
                const sx = source.x + source.element.offsetWidth / 2;
                const sy = source.y + source.element.offsetHeight / 2;
                const previewLine = document.getElementById('connection-preview-line');
                if (previewLine) {
                    previewLine.setAttribute('d', `M ${sx} ${sy} L ${worldX} ${worldY}`);
                }
            }
        }

        // Priority 5: Ghost Clone Follow
        if (ghostClone) {
            const worldX = (e.clientX - state.pan.x) / state.zoom;
            const worldY = (e.clientY - state.pan.y) / state.zoom;
            ghostClone.style.left = `${worldX - 10}px`;
            ghostClone.style.top = `${worldY - 10}px`;
        }
    });

    document.addEventListener('mouseup', (e) => {
        // Cancel connection if clicking on empty canvas
        if (state.isConnecting && e.target.id === 'canvas-world') {
            cleanupConnectionProcess();
        }
        if (isDraggingPrintFrame) {
            isDraggingPrintFrame = false;
            draggedPageId = null;
            markDirty();
        }

        if (state.draggingControlHandle) {
            state.draggingControlHandle = null;
            // Hide control handle after dragging
            if (state.selectedEdge && state.selectedEdge.controlHandle) {
                state.selectedEdge.controlHandle.style.display = 'none';
            }
        }

        if (isDraggingNodes) {
            state.selectedIds.forEach(id => {
                if (state.nodes[id]) state.nodes[id].element.classList.remove('dragging');
            });

            if (!didDragNodes && pendingDeselectId) {
                clearSelection();
            }

            if (didDragNodes) markDirty();
        }

        isDraggingNodes = false;
        isDraggingCanvas = false;
        pendingDeselectId = null;
    });

    canvas.addEventListener('click', (e) => {
        if (cloningData && ghostClone) {
            const worldX = (e.clientX - state.pan.x) / state.zoom;
            const worldY = (e.clientY - state.pan.y) / state.zoom;

            createNode(cloningData.type, worldX - 10, worldY - 10, cloningData);
            cancelCloning();
            e.stopPropagation();
            return;
        }

        if (didDragNodes) return;
    });

    canvas.addEventListener('mousedown', (e) => {
        if (e.target === canvas || e.target === world || e.target === svgLayer) {
            clearSelection();
            isDraggingCanvas = true;
            dragStartPos = { x: e.clientX - state.pan.x, y: e.clientY - state.pan.y };
        }
    });

    // Handle Zooming via Mouse Wheel + Ctrl (Native bypass)
    canvas.addEventListener('wheel', (e) => {
        if (e.ctrlKey) {
            e.preventDefault(); // Stop native browser scaling
            const zoomSpeed = 0.002;
            const direction = -e.deltaY;

            const prevZoom = state.zoom;
            // Ensure we zoom towards the cursor
            const mouseX = e.clientX;
            const mouseY = e.clientY;
            const curWorldX = (mouseX - state.pan.x) / prevZoom;
            const curWorldY = (mouseY - state.pan.y) / prevZoom;

            let newZoom = state.zoom * Math.exp(direction * zoomSpeed);
            newZoom = Math.max(0.1, Math.min(newZoom, 5)); // cap zoom 10% to 500%

            state.pan.x = mouseX - (curWorldX * newZoom);
            state.pan.y = mouseY - (curWorldY * newZoom);
            state.zoom = newZoom;

            updateWorldTransform();
        }
    }, { passive: false });

    function updateWorldTransform() {
        world.style.transform = `translate(${state.pan.x}px, ${state.pan.y}px) scale(${state.zoom})`;

        const grid = document.getElementById('grid-background');
        if (grid) {
            const scaledSize = 20 * state.zoom;
            grid.style.backgroundSize = `${scaledSize}px ${scaledSize}px`;
            grid.style.backgroundPosition = `${state.pan.x}px ${state.pan.y}px`;
        }
    }


    // ===========================
    // KEYBOARD
    // ===========================

    let clipboard = [];

    // Show/hide control handles based on Shift key
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Shift' && state.selectedEdge && state.selectedEdge.controlHandle) {
            state.selectedEdge.controlHandle.style.display = 'block';
        }
    });

    document.addEventListener('keyup', (e) => {
        if (e.key === 'Shift' && state.selectedEdge && state.selectedEdge.controlHandle) {
            state.selectedEdge.controlHandle.style.display = 'none';
        }
    });

    document.addEventListener('keydown', (e) => {
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

        // Select All
        if (e.ctrlKey && e.key === 'a') {
            e.preventDefault();
            selectAll();
            return;
        }

        // Clear Selection
        if (e.key === 'Escape') {
            clearSelection();
            return;
        }

        // Copy
        if (e.ctrlKey && e.key === 'c') {
            if (state.selectedIds.size > 0) {
                clipboard = Array.from(state.selectedIds).map(id => {
                    const n = state.nodes[id];
                    let rowsData = [];

                    if (n.element.querySelector('.calc-rows-container')) {
                        const rows = n.element.querySelectorAll('.calc-row');
                        rows.forEach(row => {
                            const label = row.querySelector('.calc-label').value;
                            const val = parseFloat(row.querySelector('.value-input').value) || 0;
                            rowsData.push({ label, value: val });
                        });
                    }

                    let title = n.title;
                    if (n.type === 'result') {
                        const inp = n.element.querySelector('.result-title-input');
                        if (inp) title = inp.value;
                    }

                    let text = n.text;
                    if (n.type === 'note' || n.type === 'text') {
                        const ta = n.element.querySelector('textarea');
                        if (ta) text = ta.value;
                    }

                    return {
                        type: n.type,
                        x: n.x,
                        y: n.y,
                        value: n.value,
                        text,
                        title,
                        color: n.color,
                        rowsData,
                        topRows: scrapeTextRows(n.element.querySelector('.top-text-rows')),
                        bottomRows: scrapeTextRows(n.element.querySelector('.bottom-text-rows'))
                    };
                });
            }
        }

        // Paste
        if (e.ctrlKey && e.key === 'v') {
            if (clipboard.length > 0) {
                clearSelection();
                clipboard.forEach(item => {
                    const newX = item.x + 20;
                    const newY = item.y + 20;
                    // Ensure fresh ID for pasted items
                    const newNodeId = createNode(item.type, newX, newY, { ...item, id: null });
                    state.selectedIds.add(newNodeId);
                    state.nodes[newNodeId].element.classList.add('selected');
                });
            }
        }

        if (e.key === 'Delete' || e.key === 'Backspace') {
            // Priority 1: Selected Handle (Mid-point)
            if (state.selectedHandle && state.selectedHandle.type === 'mid') {
                const { edge, index } = state.selectedHandle;
                // Rule: At least 1 point must remain as requested
                if (edge.controlOffsets.length > 1) {
                    edge.controlOffsets.splice(index, 1);
                    state.selectedHandle = null;
                    updateLines();
                    markDirty();
                    return; // Intercept delete
                }
            }

            // Priority 2: Selected Nodes
            const toDelete = Array.from(state.selectedIds);
            toDelete.forEach(id => removeNode(id));

            // Priority 3: Selected Edge
            if (state.selectedEdge) {
                state.selectedEdge.lineElement.remove();
                if (state.selectedEdge.hitArea) state.selectedEdge.hitArea.remove();
                if (state.selectedEdge.arrowContainer) state.selectedEdge.arrowContainer.remove();
                if (state.selectedEdge.handles) {
                    state.selectedEdge.handles.start.remove();
                    state.selectedEdge.handles.end.remove();
                }
                if (state.selectedEdge.midHandles) {
                    state.selectedEdge.midHandles.forEach(h => h.remove());
                }
                state.edges = state.edges.filter(e => e !== state.selectedEdge);
                state.selectedEdge = null;
                recalculate();
                markDirty();
            }
        }

        // Shift + E: Add point to selected line
        if (e.shiftKey && e.key.toLowerCase() === 'e') {
            if (state.selectedEdge) {
                state.selectedEdge.controlOffsets.push({ x: 0, y: 0 });
                // Auto-select the new point
                state.selectedHandle = {
                    edge: state.selectedEdge,
                    index: state.selectedEdge.controlOffsets.length - 1,
                    type: 'mid'
                };
                updateLines();
                markDirty();
            }
        }

        if (e.ctrlKey && e.key === 's') {
            e.preventDefault();
            document.getElementById('save-board').click();
        }

        // 'C' for Connect
        if (e.key.toLowerCase() === 'c' && e.target.tagName !== 'INPUT' && e.target.tagName !== 'TEXTAREA') {
            document.getElementById('tool-connect').click();
        }

        if (e.key === 'Escape') {
            cancelCloning();
        }
    });

    // ===========================
    // SAVE/LOAD
    // ===========================

    function scrapeTextRows(container) {
        if (!container) return [];
        return Array.from(container.querySelectorAll('.text-row')).map(row => {
            const input = row.querySelector('.text-row-input');
            return {
                text: input.textContent,
                bold: input.style.fontWeight === 'bold',
                italic: input.style.fontStyle === 'italic',
                fontSize: input.style.fontSize,
                color: input.style.color
            };
        });
    }

    function getSerializedData() {
        const serializedNodes = {};
        Object.values(state.nodes).forEach(n => {
            let rowsData = [];
            if ((n.type === 'note' || n.type === 'subtract') && n.element.querySelector('.calc-rows-container')) {
                const rows = n.element.querySelectorAll('.calc-row');
                rows.forEach(row => {
                    const labelInp = row.querySelector('.calc-label');
                    const valInp = row.querySelector('.value-input');
                    rowsData.push({
                        label: labelInp.value,
                        value: parseFloat(valInp.textContent.replace(',', '.')) || 0,
                        bold: labelInp.style.fontWeight === 'bold',
                        italic: labelInp.style.fontStyle === 'italic',
                        fontSize: labelInp.style.fontSize,
                        color: labelInp.style.color
                    });
                });
            } else if (n.type === 'text' && n.element.querySelector('.main-text-rows')) {
                rowsData = scrapeTextRows(n.element.querySelector('.main-text-rows'));
            }

            let title = n.title;
            if (n.type === 'result') {
                const inp = n.element.querySelector('.result-title-input');
                if (inp) title = inp.value;
            }

            let text = n.text;

            serializedNodes[n.id] = {
                id: n.id, type: n.type, x: n.x, y: n.y,
                value: n.value, text, title,
                color: n.color,
                rowsData,
                matrixData: n.matrixData || null,
                columns: n.columns || [],
                totals: n.totals || {},
                topRows: scrapeTextRows(n.element.querySelector('.top-text-rows')),
                bottomRows: scrapeTextRows(n.element.querySelector('.bottom-text-rows')),
                cellStyles: n.cellStyles || {},
                isCollapsed: n.isCollapsed || false
            };
        });
        return {
            nodes: serializedNodes,
            edges: state.edges.map(e => ({
                fromId: e.fromId,
                toId: e.toId,
                controlOffsets: e.controlOffsets,
                lineColor: e.lineColor || null,
                arrowColor: e.arrowColor || null
            })),
            printPages: printPages, // Persist print pages
            printPagesVisible: printPagesVisible, // Persist visibility state
            ghostModeEnabled: ghostModeEnabled, // Persist ghost mode
            isSplineMode: state.isSplineMode // Persist spline state
        };
    }

    function loadBoardData(data) {
        Object.keys(state.nodes).forEach(id => removeNode(id));
        state.edges = [];
        svgLayer.innerHTML = '<defs><marker id="arrowhead" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto"><polygon points="0 0, 10 3.5, 0 7" fill="#4B5563" /></marker></defs>';

        // Ensure SVG layer covers the world area
        svgLayer.setAttribute('width', '4000');
        svgLayer.setAttribute('height', '4000');
        svgLayer.style.position = 'absolute';
        svgLayer.style.left = '0';
        svgLayer.style.top = '0';
        svgLayer.style.pointerEvents = 'none';

        if (data.nodes) {
            const values = Object.values(data.nodes);
            values.forEach(n => {
                const node = createNode(n.type, n.x, n.y, n);
                if (state.nodes[node]) {
                    if (n.cellStyles) state.nodes[node].cellStyles = n.cellStyles;
                    if (n.isCollapsed !== undefined) state.nodes[node].isCollapsed = n.isCollapsed;
                }
            });
            // Update nextId to avoid collisions
            const ids = values.map(n => parseInt(n.id.split('_')[1]) || 0);
            if (ids.length > 0) {
                nextId = Math.max(...ids) + 1;
            }
        }

        if (data.edges) {
            data.edges.forEach(e => {
                createEdge(e.fromId, e.toId);
                const edge = state.edges[state.edges.length - 1];
                if (e.controlOffsets) edge.controlOffsets = e.controlOffsets;
                else if (e.controlOffset) edge.controlOffsets = [e.controlOffset];
            });
        }

        // Restore print pages
        if (data.printPages && Array.isArray(data.printPages)) {
            printPages.length = 0;
            data.printPages.forEach(p => printPages.push(p));
            nextPageId = Math.max(...printPages.map(p => parseInt(p.id.split('_')[1]) || 0)) + 1;
            renderPagesList();
            updateAllPrintFrames();
        }

        // Restore print area visibility
        if (data.printPagesVisible !== undefined) {
            printPagesVisible = data.printPagesVisible;
            if (printPagesVisible) {
                document.getElementById('print-settings').classList.add('visible');
                document.getElementById('toggle-print-frame').classList.add('active');
            } else {
                document.getElementById('print-settings').classList.remove('visible');
                document.getElementById('toggle-print-frame').classList.remove('active');
            }
            updateAllPrintFrames();
        }

        // Restore ghost mode
        if (data.ghostModeEnabled !== undefined) {
            ghostModeEnabled = data.ghostModeEnabled;
            document.getElementById('toggle-ghost-print').classList.toggle('active', ghostModeEnabled);
            updateAllPrintFrames();
        }

        // Restore spline mode
        if (data.isSplineMode !== undefined) {
            state.isSplineMode = data.isSplineMode;
            document.getElementById('toggle-splines').classList.toggle('active', state.isSplineMode);
        }

        updateLines();
        recalculate();
        isDirty = false;
    }

    function fitAllNodes() {
        const nodes = Object.values(state.nodes);
        if (nodes.length === 0) return;

        const padding = 80;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

        nodes.forEach(node => {
            const w = node.element ? node.element.offsetWidth : 200;
            const h = node.element ? node.element.offsetHeight : 150;
            minX = Math.min(minX, node.x);
            minY = Math.min(minY, node.y);
            maxX = Math.max(maxX, node.x + w);
            maxY = Math.max(maxY, node.y + h);
        });

        const contentW = maxX - minX;
        const contentH = maxY - minY;
        const viewW = window.innerWidth;
        const viewH = window.innerHeight;

        const zoomX = (viewW - padding * 2) / contentW;
        const zoomY = (viewH - padding * 2) / contentH;
        const newZoom = Math.min(zoomX, zoomY, 2); // max zoom: 2x

        state.zoom = newZoom;
        state.pan.x = padding - minX * newZoom + (viewW - padding * 2 - contentW * newZoom) / 2;
        state.pan.y = padding - minY * newZoom + (viewH - padding * 2 - contentH * newZoom) / 2;
        updateWorldTransform();
    }

    window.applyGlobalStyles = function (newPrefs) {
        window.miroPrefs = newPrefs;

        // Loop through ALL existing nodes to apply new global defaults
        Object.values(state.nodes).forEach(node => {
            if (!node.element) return;

            // 1. Update Result nodes specific titles and containers
            if (node.type === 'result') {
                const title = node.element.querySelector('.result-title-input');
                if (title) title.style.fontSize = newPrefs.defaultFontSizeTitle + 'px';

                const rowsDiv = node.element.querySelector('.result-rows');
                if (rowsDiv) rowsDiv.style.fontSize = newPrefs.defaultFontSizeResult + 'px';
            }

            // 2. Update Note / Subtract Calculation rows (Labels and Inputs)
            if (node.type === 'note' || node.type === 'subtract') {
                node.element.querySelectorAll('.calc-label, .value-input').forEach(input => {
                    const styleId = input._miroStyleId;
                    const hasManualSize = node.cellStyles && node.cellStyles[styleId] && node.cellStyles[styleId].fontSize;
                    if (!hasManualSize) {
                        input.style.fontSize = newPrefs.defaultFontSizeNote + 'px';
                    }
                });
            }

            // 3. Update Text main rows
            if (node.type === 'text') {
                node.element.querySelectorAll('.main-text-rows .text-row-input').forEach(input => {
                    const styleId = input._miroStyleId;
                    const hasManualSize = node.cellStyles && node.cellStyles[styleId] && node.cellStyles[styleId].fontSize;
                    if (!hasManualSize) {
                        input.style.fontSize = newPrefs.defaultFontSizeText + 'px';
                    }
                });
            }

            // 4. Update Header/Footer text rows for ALL types
            node.element.querySelectorAll('.top-text-rows .text-row-input, .bottom-text-rows .text-row-input').forEach(input => {
                const styleId = input._miroStyleId;
                const hasManualSize = node.cellStyles && node.cellStyles[styleId] && node.cellStyles[styleId].fontSize;
                if (!hasManualSize) {
                    input.style.fontSize = newPrefs.defaultFontSizeNote + 'px';
                }
            });
        });

        // Force recalculate for Result content and weight-based arrows
        recalculate();
        // Update connections for new arrow spacing
        updateLines();

        // Use a dynamic style sheet to guarantee CSS specificity over ANYTHING
        let dynStyle = document.getElementById('dynamic-miro-styles');
        if (!dynStyle) {
            dynStyle = document.createElement('style');
            dynStyle.id = 'dynamic-miro-styles';
            document.head.appendChild(dynStyle);
        }

        const gridDisplay = (newPrefs.showGrid !== false) ? 'block' : 'none';
        const bgColor = newPrefs.backgroundColor || '#f5f5f5';

        dynStyle.innerHTML = `
            #grid-background {
                display: ${gridDisplay} !important;
                opacity: ${gridDisplay === 'none' ? '0' : '1'} !important;
            }
            body, #canvas {
                background-color: ${bgColor} !important;
            }
        `;

        console.log("Global preferences applied to all nodes, background, and grid.");
    };

    // Session storage for F5
    window.addEventListener('beforeunload', (e) => {
        if (isDirty) {
            e.preventDefault();
            e.returnValue = '';
        }
        sessionStorage.setItem('miro_session', JSON.stringify(getSerializedData()));
    });

    const sessionData = sessionStorage.getItem('miro_session');
    if (sessionData) {
        try {
            loadBoardData(JSON.parse(sessionData));
            // Auto zoom-to-fit after load
            requestAnimationFrame(() => fitAllNodes());
        } catch (e) {
            console.error('Session load failed', e);
        }
    }

    // ===========================
    // PRINT FRAME FUNCTIONS
    // ===========================

    function updateAllPrintFrames() {
        const world = document.getElementById('world');

        // Remove all existing print frames
        world.querySelectorAll('.print-frame').forEach(f => f.remove());

        // Only hide if BOTH are false
        if (!printPagesVisible && !ghostModeEnabled) {
            return;
        }

        if (printPages.length === 0) return;

        // Render each enabled page as a separate frame
        printPages.forEach((page, index) => {
            if (!page.enabled) return;

            // Get format dimensions
            let format = PRINT_FORMATS[page.format];
            if (page.format === 'CUSTOM') {
                format = { width: page.customWidth, height: page.customHeight };
            }

            // Convert mm to pixels (96 DPI: 1mm ≈ 3.78px)
            const mmToPx = 3.78;
            let width = format.width * mmToPx;
            let height = format.height * mmToPx;

            // Swap dimensions for landscape
            if (page.orientation === 'landscape') {
                [width, height] = [height, width];
            }

            // Create frame element
            // LOGIC: If settings are closed but ghost mode is on, make it non-interactive
            const isGhost = !printPagesVisible && ghostModeEnabled;

            const frameEl = document.createElement('div');
            frameEl.className = 'print-frame visible' + (isGhost ? ' ghost' : '');
            frameEl.dataset.pageId = page.id;
            frameEl.style.left = page.x + 'px';
            frameEl.style.top = page.y + 'px';
            frameEl.style.width = width + 'px';
            frameEl.style.height = height + 'px';

            if (isGhost) {
                frameEl.style.pointerEvents = 'none'; // CRITICAL: Work "through" the frame
            }

            // Add drag handle (visual only) - Hide in ghost mode
            if (!isGhost) {
                const dragHandle = document.createElement('div');
                dragHandle.className = 'print-drag-handle';
                dragHandle.innerHTML = `
                    <svg viewBox="0 0 24 24" fill="#fde047" class="grab-icon" stroke="#1e293b" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M18 11V6a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v0"/>
                        <path d="M14 10V4a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v2"/>
                        <path d="M10 10.5V6a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v8"/>
                        <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/>
                    </svg>
                    <span>Halten zum Verschieben (Seite ${index + 1})</span>
                `;
                dragHandle.title = 'Seite verschieben';
                frameEl.appendChild(dragHandle);

                // Make entire frame draggable
                frameEl.addEventListener('mousedown', (e) => {
                    // Allow interactions with inner elements (like checkboxes if we add them later)
                    if (e.target.tagName === 'INPUT' || e.target.tagName === 'BUTTON') return;

                    e.preventDefault(); // Prevent text selection
                    e.stopPropagation(); // Prevent map panning

                    isDraggingPrintFrame = true;
                    draggedPageId = page.id;
                    dragFrameStartPos = { x: e.clientX, y: e.clientY };
                    dragFrameStartOffset = { x: page.x, y: page.y };
                });

                // Add label
                const label = document.createElement('div');
                label.className = 'print-label';
                const orientationText = page.orientation === 'portrait' ? 'Hochformat' : 'Querformat';
                label.textContent = `Seite ${index + 1} - ${page.format} - ${orientationText}`;
                frameEl.appendChild(label);

                // Add corner markers
                ['tl', 'tr', 'bl', 'br'].forEach(pos => {
                    const corner = document.createElement('div');
                    corner.className = `print-corner ${pos}`;
                    frameEl.appendChild(corner);
                });
            }
            // Add margin visualization
            const margins = page.margins || { top: 0, right: 0, bottom: 0, left: 0 };
            const mTop = margins.top * mmToPx;
            const mRight = margins.right * mmToPx;
            const mBottom = margins.bottom * mmToPx;
            const mLeft = margins.left * mmToPx;

            const marginLine = document.createElement('div');
            marginLine.className = 'print-margin-line';
            marginLine.style.position = 'absolute';
            marginLine.style.left = mLeft + 'px';
            marginLine.style.top = mTop + 'px';
            marginLine.style.width = (width - mLeft - mRight) + 'px';
            marginLine.style.height = (height - mTop - mBottom) + 'px';
            marginLine.style.border = '1px dashed rgba(59, 130, 246, 0.5)';
            marginLine.style.pointerEvents = 'none';
            frameEl.appendChild(marginLine);

            world.appendChild(frameEl);
        });
    }

    document.getElementById('print-board').addEventListener('click', () => {
        printBoard();
    });

    function printBoard() {
        const enabledPages = printPages.filter(p => p.enabled);

        if (enabledPages.length === 0) {
            alert('Keine Seiten zum Drucken ausgewählt!');
            return;
        }

        // Create print window
        const printWindow = window.open('', '_blank', 'width=800,height=600');

        // Build base HTML and CSS
        let html = `
<!DOCTYPE html>
<html>
<head>
    <title>Miro Board - Multi-Page-Druck</title>
    <link rel="stylesheet" href="style.css">
    <style>
        body { margin: 0; padding: 0; background: #eee; }
        .page-container {
            background: white;
            position: relative;
            margin: 20px auto;
            box-shadow: 0 0 10px rgba(0,0,0,0.1);
            overflow: hidden;
            page-break-after: always;
        }
        .node {
            position: absolute;
            border-radius: 4px;
            padding: 12px;
            box-shadow: 0 2px 4px rgba(0,0,0,0.1);
            font-family: Arial, sans-serif;
            box-sizing: border-box;
            overflow: hidden;
        }
        .node-content { font-size: 13px; line-height: 1.4; word-wrap: break-word; }
        .node-title { font-weight: bold; margin-bottom: 8px; }
        
        @media print {
            body { background: none; }
            .page-container { margin: 0; box-shadow: none; border: none; }
            .no-print { display: none; }
        }
        /* Ensure cloned nodes look right */
        .node {
            cursor: default !important;
            box-shadow: 0 2px 4px rgba(0,0,0,0.1) !important;
        }
    </style>
</head>
<body>
    <div class="no-print" style="text-align:center; padding: 20px; background: #f8f9fa; border-bottom: 1px solid #ddd;">
        <button onclick="window.print()" style="padding: 10px 20px; cursor: pointer; background: #3b82f6; color: white; border: none; border-radius: 4px; font-weight: bold;">🖨️ Jetzt Drucken</button>
        <p style="font-size: 12px; color: #666; margin-top: 10px;">Bitte stellen Sie im Browser-Druckdialog "Hintergrundgrafiken" auf EIN.</p>
    </div>
`;

        const mmToPx = 3.78;

        enabledPages.forEach((page, index) => {
            let pWidth, pHeight;
            if (page.format === 'CUSTOM') {
                pWidth = page.customWidth;
                pHeight = page.customHeight;
            } else {
                pWidth = PRINT_FORMATS[page.format].width;
                pHeight = PRINT_FORMATS[page.format].height;
            }

            if (page.orientation === 'landscape') {
                [pWidth, pHeight] = [pHeight, pWidth];
            }

            const pxWidth = pWidth * mmToPx;
            const pxHeight = pHeight * mmToPx;

            const frameRect = {
                x: page.x,
                y: page.y,
                right: page.x + pxWidth,
                bottom: page.y + pxHeight
            };

            html += `<div class="page-container" style="width: ${pxWidth}px; height: ${pxHeight}px; position: relative;">`;

            // Add margin lines in preview
            const margins = page.margins || { top: 0, right: 0, bottom: 0, left: 0 };
            const mTop = margins.top * mmToPx;
            const mRight = margins.right * mmToPx;
            const mBottom = margins.bottom * mmToPx;
            const mLeft = margins.left * mmToPx;

            html += `
                <div class="print-margin-line no-print" style="
                    position: absolute;
                    left: ${mLeft}px; 
                    top: ${mTop}px; 
                    width: ${pxWidth - mLeft - mRight}px; 
                    height: ${pxHeight - mTop - mBottom}px;
                    z-index: 9999;
                    border: 1px dashed #3b82f6;
                    pointer-events: none;
                "></div>
            `;

            html += `<div class="print-page" style="width:${pxWidth}px; height:${pxHeight}px; position:relative; background:white; overflow:hidden; page-break-after:always; border:1px solid #eee;">`;

            // --- NEW: Add Connections (SVG) to Normal Print ---
            const svgOriginal = document.getElementById('connections-layer');
            if (svgOriginal) {
                const svgClone = svgOriginal.cloneNode(true);
                svgClone.setAttribute('width', pxWidth);
                svgClone.setAttribute('height', pxHeight);
                svgClone.setAttribute('viewBox', `${frameRect.x} ${frameRect.y} ${pxWidth} ${pxHeight}`);
                svgClone.style.position = 'absolute';
                svgClone.style.left = '0';
                svgClone.style.top = '0';
                svgClone.style.width = '100%';
                svgClone.style.height = '100%';
                svgClone.style.zIndex = '5'; // Below nodes
                html += svgClone.outerHTML;
            }

            Object.values(state.nodes).forEach(node => {
                const nodeRect = node.element.getBoundingClientRect();
                const nodeW = node.element.offsetWidth;
                const nodeH = node.element.offsetHeight;

                const overlap = !(node.x > frameRect.right ||
                    node.x + nodeW < frameRect.x ||
                    node.y > frameRect.bottom ||
                    node.y + nodeH < frameRect.y);

                if (overlap) {
                    const relX = node.x - page.x;
                    const relY = node.y - page.y;

                    // Clone the entire node element
                    const clone = node.element.cloneNode(true);
                    clone.classList.remove('selected', 'dragging');

                    // Style the clone for the print window
                    clone.style.position = 'absolute';
                    clone.style.left = relX + 'px';
                    clone.style.top = relY + 'px';
                    clone.style.margin = '0';
                    clone.style.transform = 'none';

                    // CRITICAL: Replace inputs/textareas with text for printing
                    const inputs = clone.querySelectorAll('input, textarea');
                    inputs.forEach((input, inputIdx) => {
                        const originalInput = node.element.querySelectorAll('input, textarea')[inputIdx];
                        const span = document.createElement('span');
                        span.textContent = originalInput.value;

                        // Copy basic styles
                        const style = window.getComputedStyle(originalInput);
                        span.style.display = 'inline-block';
                        span.style.width = style.width;
                        span.style.height = 'auto'; // Let it grow if needed, or use style.height
                        span.style.minHeight = style.height;
                        span.style.fontSize = style.fontSize;
                        span.style.fontFamily = style.fontFamily;
                        span.style.fontWeight = style.fontWeight;
                        span.style.padding = style.padding;
                        span.style.color = style.color;
                        span.style.boxSizing = 'border-box';
                        span.style.whiteSpace = 'pre-wrap'; // Preserve newlines
                        span.style.wordBreak = 'break-word';

                        // Logic: Only force white background and border for the small input fields (rows)
                        // The large note/title areas should stay transparent if they are on the board
                        if (input.tagName === 'INPUT' && !input.classList.contains('result-title-input')) {
                            span.style.backgroundColor = 'white';
                            span.style.border = '1px solid #ddd';
                            span.style.borderRadius = '2px';
                        } else {
                            // Textareas (Note content) OR Result Title Inputs
                            span.style.backgroundColor = 'transparent';
                            span.style.border = 'none';
                        }

                        // Replace
                        input.parentNode.replaceChild(span, input);
                    });

                    // Hide UI-only elements in the printout
                    clone.querySelectorAll('.node-toolbar, .delete-btn, .row-delete-btn, .text-row-btn, .color-picker-btn, .color-palette, .add-row-btn, .result-controls, .node-controls').forEach(el => {
                        el.style.display = 'none';
                    });

                    html += clone.outerHTML;
                }
            });

            html += `</div></div>`;
        });

        html += `</body></html>`;

        printWindow.document.write(html);
        printWindow.document.close();
    }

    // ===========================

    // PDF EXPORT
    // ===========================

    document.getElementById('export-pdf').addEventListener('click', () => {
        exportToPDF();
    });

    async function exportToPDF() {
        const { jsPDF } = window.jspdf;
        const enabledPages = printPages.filter(p => p.enabled);

        if (enabledPages.length === 0) {
            alert('Keine Seiten zum Exportieren ausgewählt!');
            return;
        }

        // Show loading state
        const btn = document.getElementById('export-pdf');
        const originalText = btn.textContent;
        btn.textContent = '⏳';
        btn.disabled = true;

        try {
            const pdf = new jsPDF({
                orientation: enabledPages[0].orientation,
                unit: 'mm',
                format: enabledPages[0].format.toLowerCase() === 'custom' ?
                    [enabledPages[0].customWidth, enabledPages[0].customHeight] :
                    enabledPages[0].format.toLowerCase()
            });

            for (let i = 0; i < enabledPages.length; i++) {
                const page = enabledPages[i];

                if (i > 0) {
                    const format = page.format.toLowerCase() === 'custom' ?
                        [page.customWidth, page.customHeight] :
                        page.format.toLowerCase();
                    pdf.addPage(format, page.orientation);
                }

                // Render page content
                const canvas = await renderPageToCanvas(page);
                const imgData = canvas.toDataURL('image/png');

                let width, height;
                if (page.format === 'CUSTOM') {
                    width = page.customWidth;
                    height = page.customHeight;
                } else {
                    const fmt = PRINT_FORMATS[page.format];
                    width = fmt.width;
                    height = fmt.height;
                }

                if (page.orientation === 'landscape') {
                    [width, height] = [height, width];
                }

                pdf.addImage(imgData, 'PNG', 0, 0, width, height);
            }

            pdf.save('miro-board-export.pdf');

        } catch (err) {
            console.error('PDF Export failed:', err);
            alert('Fehler beim PDF-Export: ' + err.message);
        } finally {
            btn.textContent = originalText;
            btn.disabled = false;
        }
    }

    async function renderPageToCanvas(page) {
        // 1. Identify nodes inside the frame
        const nodesToRender = [];
        const mmToPx = 3.78;
        let pWidth, pHeight;

        if (page.format === 'CUSTOM') {
            pWidth = page.customWidth;
            pHeight = page.customHeight;
        } else {
            pWidth = PRINT_FORMATS[page.format].width;
            pHeight = PRINT_FORMATS[page.format].height;
        }

        if (page.orientation === 'landscape') {
            [pWidth, pHeight] = [pHeight, pWidth];
        }

        const frameRect = {
            x: page.x,
            y: page.y,
            width: pWidth * mmToPx,
            height: pHeight * mmToPx,
            right: page.x + (pWidth * mmToPx),
            bottom: page.y + (pHeight * mmToPx)
        };

        // Find intersecting nodes
        Object.values(state.nodes).forEach(node => {
            // Simple check: center of node inside frame?
            // Better: Check overlap
            const nodeRect = node.element.getBoundingClientRect();
            // Convert viewport rect to world coords
            const nodeWorldX = node.x;
            const nodeWorldY = node.y;
            const nodeW = node.element.offsetWidth;
            const nodeH = node.element.offsetHeight;

            const overlap = !(nodeWorldX > frameRect.right ||
                nodeWorldX + nodeW < frameRect.x ||
                nodeWorldY > frameRect.bottom ||
                nodeWorldY + nodeH < frameRect.y);

            if (overlap) {
                nodesToRender.push({ node, x: nodeWorldX, y: nodeWorldY });
            }
        });

        // 2. Create temporary container for capturing
        const container = document.createElement('div');
        container.style.position = 'fixed';
        container.style.left = '-9999px';
        container.style.top = '0';
        container.style.width = frameRect.width + 'px';
        container.style.height = frameRect.height + 'px';
        container.style.backgroundColor = 'white'; // PDF background
        container.style.overflow = 'hidden';

        document.body.appendChild(container);

        // --- NEW: Add Connections (SVG) to PDF ---
        const svgOriginal = document.getElementById('connections-layer');
        if (svgOriginal) {
            const svgClone = svgOriginal.cloneNode(true);
            svgClone.setAttribute('width', frameRect.width);
            svgClone.setAttribute('height', frameRect.height);
            // The viewBox should match the area of the board we are capturing
            svgClone.setAttribute('viewBox', `${frameRect.x} ${frameRect.y} ${frameRect.width} ${frameRect.height}`);
            svgClone.style.position = 'absolute';
            svgClone.style.left = '0';
            svgClone.style.top = '0';
            svgClone.style.width = '100%';
            svgClone.style.height = '100%';
            svgClone.style.zIndex = '5'; // Below nodes
            container.appendChild(svgClone);
        }

        // 3. Clone and position nodes relative to frame
        nodesToRender.forEach(item => {
            const clone = item.node.element.cloneNode(true);
            clone.classList.remove('selected', 'dragging');

            // FIX: Replace inputs/textareas with styled divs for better rendering quality
            const inputs = clone.querySelectorAll('input, textarea');
            inputs.forEach(input => {
                const div = document.createElement('div');
                div.textContent = input.value;

                // Copy computed styles
                const style = window.getComputedStyle(input);
                div.style.cssText = style.cssText;

                // Override specific styles for print quality
                // IMPORTANT: Do NOT force position: absolute here, it breaks the layout!
                div.style.border = 'none';
                div.style.background = 'transparent';
                div.style.resize = 'none';
                div.style.overflow = 'hidden';
                div.style.whiteSpace = 'pre-wrap';

                // Emulate input text vertical centering
                div.style.display = 'flex';
                div.style.alignItems = 'center';
                div.style.boxSizing = 'border-box';

                // FIX: Reduce font size more aggressively (85%) and force standard font
                // html2canvas text rendering is significantly larger/bolder than inputs
                let fontSize = parseFloat(style.fontSize);
                if (fontSize > 0) {
                    div.style.fontSize = (fontSize * 0.85) + 'px';
                    // Also adjust line-height to prevent vertical expansion
                    let lineHeight = parseFloat(style.lineHeight);
                    if (!isNaN(lineHeight)) {
                        div.style.lineHeight = (lineHeight * 0.85) + 'px';
                    }
                }

                // Force Arial to ensure standard rendering width
                div.style.fontFamily = 'Arial, sans-serif';
                // Reduce letter spacing to fix "too wide" issue
                div.style.letterSpacing = '-0.3px';

                // Fix offsets if needed based on input type
                // Logic: Only force white background and border for the small input fields (rows)
                // The large note/title areas should stay transparent if they are on the board
                if (input.tagName === 'INPUT' && !input.classList.contains('result-title-input')) {
                    div.style.backgroundColor = 'white';
                    div.style.border = '1px solid #ddd';
                    div.style.borderRadius = '2px';
                } else {
                    // Textareas (Note content) OR Result Title Inputs
                    div.style.backgroundColor = 'transparent';
                    div.style.border = 'none';
                }
                input.parentNode.replaceChild(div, input);
            });

            // Hide UI-only elements in the PDF
            clone.querySelectorAll('.node-toolbar, .delete-btn, .row-delete-btn, .text-row-btn, .color-picker-btn, .color-palette, .add-row-btn, .result-controls, .node-controls').forEach(el => {
                el.style.display = 'none';
            });

            clone.style.position = 'absolute';
            clone.style.left = (item.x - frameRect.x) + 'px';
            clone.style.top = (item.y - frameRect.y) + 'px';
            clone.style.transform = 'none'; // Simplify transforms
            container.appendChild(clone);
        });

        // 4. Capture with html2canvas
        const canvas = await html2canvas(container, {
            scale: 3, // Higher quality (300 DPI approx)
            useCORS: true,
            logging: false,
            backgroundColor: (window.miroPrefs && window.miroPrefs.backgroundColor) ? window.miroPrefs.backgroundColor : '#ffffff'
        });

        document.body.removeChild(container);
        return canvas;
    }

    // ===========================
    // 3D ORBIT MODE (CAD STYLE)
    // ===========================
    let threeScene, threeCamera, threeRenderer, threeControls;
    let orbitContainer;

    function toggleOrbitMode() {
        if (state.isOrbitMode) {
            closeOrbitMode();
        } else {
            enterOrbitMode();
        }
    }

    async function enterOrbitMode() {
        if (typeof THREE === 'undefined' || !THREE.OrbitControls) {
            try {
                await loadThreeJS();
            } catch (err) {
                alert("Fehler beim Laden von 3D Bibliotheken (Three.js).");
                return;
            }
        }

        state.isOrbitMode = true;
        document.getElementById('toggle-orbit').classList.add('active');

        // Create Container
        orbitContainer = document.createElement('div');
        orbitContainer.id = 'orbit-3d-container';
        orbitContainer.style.cssText = `
            position: fixed; top: 0; left: 0; width: 100vw; height: 100vh;
            background: #e0f2fe; z-index: 5000;
        `;
        document.body.appendChild(orbitContainer);

        // Add Close Button
        const closeBtn = document.createElement('button');
        closeBtn.innerHTML = '✕ Schließen';
        closeBtn.style.cssText = `
            position: absolute; top: 20px; right: 20px; z-index: 5001;
            padding: 12px 24px; background: #ef4444; color: white;
            border: none; border-radius: 8px; cursor: pointer; font-weight: bold;
            box-shadow: 0 4px 12px rgba(0,0,0,0.3);
        `;
        closeBtn.onclick = closeOrbitMode;
        orbitContainer.appendChild(closeBtn);

        // Setup THREE
        threeScene = new THREE.Scene();
        threeScene.background = new THREE.Color(0xe0f2fe);

        threeCamera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 1, 50000);

        threeRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
        threeRenderer.setSize(window.innerWidth, window.innerHeight);
        threeRenderer.setPixelRatio(window.devicePixelRatio);
        threeRenderer.shadowMap.enabled = true;
        threeRenderer.shadowMap.type = THREE.PCFSoftShadowMap;
        orbitContainer.appendChild(threeRenderer.domElement);

        // Intensive Lighting
        threeScene.add(new THREE.AmbientLight(0xffffff, 0.4));
        const light1 = new THREE.DirectionalLight(0xffffff, 0.8);
        light1.position.set(5000, 8000, 5000);
        light1.castShadow = true;
        light1.shadow.camera.near = 500;
        light1.shadow.camera.far = 25000;
        light1.shadow.camera.left = -5000;
        light1.shadow.camera.right = 5000;
        light1.shadow.camera.top = 5000;
        light1.shadow.camera.bottom = -5000;
        light1.shadow.mapSize.width = 2048;
        light1.shadow.mapSize.height = 2048;
        threeScene.add(light1);

        const light2 = new THREE.PointLight(0xffffff, 0.5);
        light2.position.set(-5000, 2000, -5000);
        threeScene.add(light2);

        // Controls
        threeControls = new THREE.OrbitControls(threeCamera, threeRenderer.domElement);
        threeControls.enableDamping = true;

        // Build 3D World
        const nodeGroup = new THREE.Group();
        threeScene.add(nodeGroup);

        // Calc max val
        let currentMax = 1;
        Object.values(state.nodes).forEach(n => {
            const v = Math.abs(getNodeTotalValue(n.id));
            if (v > currentMax) currentMax = v;
        });

        // Store per-node geometry data for edge drawing
        const nodeGeomData = {};

        Object.values(state.nodes).forEach(node => {
            if (node.type === 'text') return;

            const rawVal = getNodeTotalValue(node.id);
            const ratio = Math.abs(rawVal) / currentMax;

            // Width & Depth = actual 2D node size; Height proportional to value
            const w = node.element ? node.element.offsetWidth : 200;
            const d = node.element ? node.element.offsetHeight : 150;
            const MIN_H = 30;
            const MAX_H = 600;
            const h = MIN_H + (MAX_H - MIN_H) * ratio;

            let nodeColorStr = '#cccccc';
            if (node.element) {
                const compStyle = window.getComputedStyle(node.element);
                if (compStyle.backgroundColor && compStyle.backgroundColor !== 'rgba(0, 0, 0, 0)') {
                    nodeColorStr = compStyle.backgroundColor;
                }
            } else if (node.color) {
                nodeColorStr = node.color;
            }
            const nodeColor = new THREE.Color(nodeColorStr);

            const geometry = new THREE.BoxGeometry(w, h, d);
            const material = new THREE.MeshPhongMaterial({
                color: nodeColor,
                emissive: nodeColor,
                emissiveIntensity: 0.12,
                shininess: 40
            });

            const cube = new THREE.Mesh(geometry, material);
            cube.castShadow = true;
            cube.receiveShadow = true;

            // World X/Z = 2D board position (centered on node)
            const cx = node.x + w / 2;
            const cz = node.y + d / 2;

            // Positive values: grow UPWARD (bottom stays at y=0)
            // Negative values: grow DOWNWARD (top stays at y=0)
            const cy = (rawVal >= 0) ? h / 2 : -h / 2;

            cube.position.set(cx, cy, cz);

            // Edge wireframe
            const edges = new THREE.EdgesGeometry(geometry);
            const edgeLine = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: 0xffffff, opacity: 0.4, transparent: true }));
            cube.add(edgeLine);

            // Read actual title from DOM (top text row or result title input)
            let nodeTitle = '';
            if (node.element) {
                // Result nodes have a dedicated title input
                const resultTitleInp = node.element.querySelector('.result-title-input');
                if (resultTitleInp) {
                    nodeTitle = resultTitleInp.value.trim();
                } else {
                    // Note/subtract: title comes from top text rows
                    const topRows = node.element.querySelectorAll('.top-text-rows .text-row-input');
                    const topTexts = Array.from(topRows).map(r => r.textContent.trim()).filter(Boolean);
                    nodeTitle = topTexts.join(' ');
                }
            }
            if (!nodeTitle) nodeTitle = (node.type === 'result') ? 'Summe' : 'Box';

            // Read all calc row labels and values for detail text
            // (only for note/subtract, not result nodes)
            const detailLines = [];
            if (node.element && node.type !== 'result') {
                node.element.querySelectorAll('.calc-row').forEach(row => {
                    const lbl = row.querySelector('.calc-label');
                    const val = row.querySelector('.value-input');
                    if (lbl && val) {
                        const lblText = lbl.value.trim();
                        const rawValText = val.textContent.trim() || '0';
                        // For subtract nodes, show value as negative
                        const numVal = parseFloat(rawValText.replace(',', '.')) || 0;
                        const displayVal = (node.type === 'subtract' && numVal !== 0)
                            ? '-' + Math.abs(numVal).toLocaleString('de-CH')
                            : rawValText;
                        if (lblText || rawValText !== '0') {
                            detailLines.push({ label: lblText, value: displayVal });
                        }
                    }
                });
            }

            // ── Build Label Canvas ──────────────────────────────────────
            // Layout:
            //   note/subtract → Title bar + rows (label | value)  — no separate total
            //   result        → Title bar + total value centered
            const lineH = 40;
            const titleBarH = 56;
            const isResult = node.type === 'result';

            // For result: just 1 value line. For note/subtract: one line per detail row (min 1)
            const contentLines = isResult ? 1 : Math.max(1, detailLines.length);
            const canvasH = titleBarH + contentLines * lineH + 12;

            const labelCanvas = document.createElement('canvas');
            labelCanvas.width = 512;
            labelCanvas.height = canvasH;
            const ctx = labelCanvas.getContext('2d');

            // Background
            const bgColor = isResult ? 'rgba(30, 10, 60, 0.90)' :
                node.type === 'subtract' ? 'rgba(60, 10, 10, 0.90)' :
                    'rgba(10, 25, 45, 0.90)';
            ctx.fillStyle = bgColor;
            ctx.fillRect(0, 0, 512, canvasH);

            // Border
            ctx.strokeStyle = 'rgba(255,255,255,0.4)';
            ctx.lineWidth = 2;
            ctx.strokeRect(2, 2, 508, canvasH - 4);

            // Title bar background
            const titleBgColor = isResult ? 'rgba(90, 40, 160, 0.6)' :
                node.type === 'subtract' ? 'rgba(150, 30, 30, 0.5)' :
                    'rgba(20, 60, 100, 0.6)';
            ctx.fillStyle = titleBgColor;
            ctx.fillRect(2, 2, 508, titleBarH - 2);

            // Title text
            ctx.fillStyle = '#ffffff';
            ctx.font = 'bold 40px Arial';
            ctx.textAlign = 'center';
            ctx.fillText(nodeTitle.substring(0, 24), 256, titleBarH - 10);

            // Divider
            ctx.strokeStyle = 'rgba(255,255,255,0.25)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(12, titleBarH);
            ctx.lineTo(500, titleBarH);
            ctx.stroke();

            const valColor = rawVal >= 0 ? '#6ee7b7' : '#fca5a5';

            if (isResult) {
                // Result node: show total value right-aligned
                ctx.font = 'bold 38px Arial';
                ctx.fillStyle = valColor;
                ctx.textAlign = 'right';
                ctx.fillText(rawVal.toLocaleString('de-CH'), 500, titleBarH + lineH - 6);
            } else {
                // Note / Subtract: show each row as "Label ............. Value"
                ctx.font = '30px Arial';
                const rows = detailLines.length > 0 ? detailLines : [{ label: '—', value: '0' }];
                rows.forEach((line, i) => {
                    const y = titleBarH + (i + 1) * lineH - 6;
                    // Label left
                    ctx.textAlign = 'left';
                    ctx.fillStyle = '#94a3b8';
                    ctx.fillText(line.label.substring(0, 18), 16, y);
                    // Value right (colored)
                    ctx.textAlign = 'right';
                    ctx.fillStyle = valColor;
                    ctx.fillText(line.value, 500, y);
                });
            }

            const tex = new THREE.CanvasTexture(labelCanvas);
            const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }));
            const spriteW = w * 1.5;
            const spriteH = (canvasH / 512) * spriteW;
            sprite.scale.set(spriteW, spriteH, 1);
            // Always above cube top
            sprite.position.y = h / 2 + spriteH / 2 + 120;
            cube.add(sprite);


            nodeGroup.add(cube);

            // Store for edge-drawing (include w,d for side-wall connection)
            nodeGeomData[node.id] = { cx, cz, cy, h, w, d };
        });

        // ── Flexible Duct Connections (HVAC-style Flexschläuche) ──────
        // Helper: find where a horizontal direction exits the side wall of a box
        function sideConnectPoint(geo, targetGeo) {
            const dx = targetGeo.cx - geo.cx;
            const dz = targetGeo.cz - geo.cz;
            const hDist = Math.sqrt(dx * dx + dz * dz) || 1;
            const dirX = dx / hDist;
            const dirZ = dz / hDist;

            // AABB ray-cast in XZ plane to find which face is hit first
            const hw = geo.w / 2;  // half-width
            const hd = geo.d / 2;  // half-depth
            const tx = Math.abs(dirX) > 0.0001 ? hw / Math.abs(dirX) : Infinity;
            const tz = Math.abs(dirZ) > 0.0001 ? hd / Math.abs(dirZ) : Infinity;
            const tMin = Math.min(tx, tz);

            // Side connection point (at cube middle height)
            return new THREE.Vector3(
                geo.cx + dirX * tMin,
                geo.cy,                // connect at cube mid-height
                geo.cz + dirZ * tMin
            );
        }

        state.edges.forEach(edge => {
            const fromNode = state.nodes[edge.fromId];
            const toNode = state.nodes[edge.toId];
            if (!fromNode || !toNode) return;

            const sg = nodeGeomData[edge.fromId];
            const tg = nodeGeomData[edge.toId];
            if (!sg || !tg) return;

            // Connection points on the SIDE WALLS (not through cube center)
            const p0 = sideConnectPoint(sg, tg);  // exit from source side
            const p3 = sideConnectPoint(tg, sg);  // entry into target side

            // Direction between connection points
            const dx = p3.x - p0.x;
            const dz = p3.z - p0.z;
            const hDist = Math.sqrt(dx * dx + dz * dz) || 1;
            const tangentLen = Math.max(hDist * 0.38, 120);
            const dirX = dx / hDist;
            const dirZ = dz / hDist;

            // S-curve: exits side horizontally, then smoothly rises/drops to target height
            const p1 = new THREE.Vector3(p0.x + dirX * tangentLen, p0.y, p0.z + dirZ * tangentLen);
            const p2 = new THREE.Vector3(p3.x - dirX * tangentLen, p3.y, p3.z - dirZ * tangentLen);

            const curve = new THREE.CatmullRomCurve3([p0, p1, p2, p3], false, 'catmullrom', 0.5);

            const ductRadius = 20;
            const arrowCount = 3;
            const gapHalf = 0.055; // half-gap size in t-space around each arrow

            // Arrow positions in curve t-space
            const arrowTs = [];
            for (let i = 1; i <= arrowCount; i++) arrowTs.push(i / (arrowCount + 1));

            // Build tube segment ranges (skip gaps around each arrow)
            const segRanges = [];
            let segStart = 0;
            arrowTs.forEach(at => {
                segRanges.push([segStart, at - gapHalf]);
                segStart = at + gapHalf;
            });
            segRanges.push([segStart, 1.0]);

            // Duct material
            const ductMat = new THREE.MeshPhongMaterial({
                color: 0x7a9ab0,
                emissive: 0x102030,
                emissiveIntensity: 0.18,
                shininess: 85,
                specular: 0x99bbcc,
                transparent: true,
                opacity: 0.82
            });

            // Create each tube segment separately
            segRanges.forEach(([tStart, tEnd]) => {
                if (tEnd <= tStart) return;
                // Sample points for this sub-segment
                const subSteps = Math.max(6, Math.round((tEnd - tStart) * 60));
                const subPts = [];
                for (let s = 0; s <= subSteps; s++) {
                    const t = tStart + (tEnd - tStart) * s / subSteps;
                    subPts.push(curve.getPoint(t));
                }
                if (subPts.length < 2) return;
                const subCurve = new THREE.CatmullRomCurve3(subPts);
                const segGeo = new THREE.TubeGeometry(subCurve, Math.max(4, subSteps), ductRadius, 10, false);
                nodeGroup.add(new THREE.Mesh(segGeo, ductMat));
            });

            // ── Black directional arrow cones in the gaps ──
            const arrowMat = new THREE.MeshPhongMaterial({ color: 0x111111, emissive: 0x000000, shininess: 10 });
            arrowTs.forEach(tv => {
                const pt = curve.getPoint(tv);
                const tan = curve.getTangent(tv).normalize();

                const coneGeo = new THREE.ConeGeometry(ductRadius + 12, ductRadius * 3, 8);
                const arrow = new THREE.Mesh(coneGeo, arrowMat);
                arrow.position.copy(pt);

                const upVec = new THREE.Vector3(0, 1, 0);
                if (Math.abs(tan.dot(upVec)) < 0.999) {
                    arrow.quaternion.setFromUnitVectors(upVec, tan);
                } else if (tan.y < 0) {
                    arrow.rotation.z = Math.PI;
                }
                nodeGroup.add(arrow);
            });

        });



        // Dynamic ground plane: sized to fit all nodes + margin
        let gMinX = Infinity, gMinZ = Infinity, gMaxX = -Infinity, gMaxZ = -Infinity;
        Object.values(state.nodes).forEach(node => {
            if (node.type === 'text') return;
            const w = node.element ? node.element.offsetWidth : 200;
            const d = node.element ? node.element.offsetHeight : 150;
            gMinX = Math.min(gMinX, node.x);
            gMinZ = Math.min(gMinZ, node.y);
            gMaxX = Math.max(gMaxX, node.x + w);
            gMaxZ = Math.max(gMaxZ, node.y + d);
        });
        const groundMargin = 300;
        const groundW = (isFinite(gMaxX) ? gMaxX - gMinX : 2000) + groundMargin * 2;
        const groundD = (isFinite(gMaxZ) ? gMaxZ - gMinZ : 2000) + groundMargin * 2;
        const groundCX = isFinite(gMinX) ? (gMinX + gMaxX) / 2 : 0;
        const groundCZ = isFinite(gMinZ) ? (gMinZ + gMaxZ) / 2 : 0;

        let currentGroundColor = '#22c55e';
        const groundGeo = new THREE.PlaneGeometry(groundW, groundD);
        const groundMat = new THREE.MeshPhongMaterial({
            color: new THREE.Color(currentGroundColor),
            transparent: true,
            opacity: 0.18,
            depthWrite: false
        });
        const ground = new THREE.Mesh(groundGeo, groundMat);
        ground.rotation.x = -Math.PI / 2;
        ground.position.set(groundCX, -1, groundCZ);
        ground.receiveShadow = true;
        threeScene.add(ground);

        // Overlay Controls
        const overlayControls = document.createElement('div');
        overlayControls.style.cssText = `
            position: absolute; bottom: 30px; left: 50%; transform: translateX(-50%);
            z-index: 5001; display: flex; gap: 15px;
            background: rgba(15, 23, 42, 0.85); padding: 12px 24px; border-radius: 12px;
            box-shadow: 0 10px 25px rgba(0,0,0,0.5); border: 1px solid rgba(255,255,255,0.1);
        `;
        orbitContainer.appendChild(overlayControls);

        const zoomBtn = document.createElement('button');
        zoomBtn.innerHTML = '🔍 Zoom Alle';
        zoomBtn.style.cssText = `
            padding: 10px 20px; background: #3b82f6; color: white; border: none;
            border-radius: 8px; cursor: pointer; font-weight: bold; font-size: 14px;
            transition: background 0.2s;
        `;
        zoomBtn.onmouseover = () => zoomBtn.style.background = '#2563eb';
        zoomBtn.onmouseout = () => zoomBtn.style.background = '#3b82f6';
        zoomBtn.onclick = () => {
            const box = new THREE.Box3().setFromObject(nodeGroup);
            if (!box.isEmpty()) {
                const center = box.getCenter(new THREE.Vector3());
                const size = box.getSize(new THREE.Vector3());
                const maxDim = Math.max(size.x, size.y, size.z);

                threeControls.target.copy(center);
                const cameraDist = maxDim * 2 || 2000;
                threeCamera.position.set(center.x, center.y + cameraDist, center.z + cameraDist);
                threeCamera.lookAt(center);
                threeControls.update();
            }
        };

        const autoRotateBtn = document.createElement('button');
        autoRotateBtn.innerHTML = '🔄 Orbit Drehen';
        autoRotateBtn.style.cssText = `
            padding: 10px 20px; background: #64748b; color: white; border: none;
            border-radius: 8px; cursor: pointer; font-weight: bold; font-size: 14px;
            transition: background 0.2s;
        `;
        autoRotateBtn.onclick = () => {
            threeControls.autoRotate = !threeControls.autoRotate;
            threeControls.autoRotateSpeed = 2.0;
            if (threeControls.autoRotate) {
                autoRotateBtn.style.background = '#10b981'; // Green active
            } else {
                autoRotateBtn.style.background = '#64748b'; // Default
            }
        };

        const hintLabel = document.createElement('div');
        hintLabel.innerText = "Maus: Linksklick = Drehen | Rechtsklick = Verschieben | Rad = Zoom";
        hintLabel.style.cssText = `
            display: flex; align-items: center; color: #94a3b8; font-size: 13px; margin-left: 10px;
        `;

        // Ground color picker button
        const groundColorWrapper = document.createElement('label');
        groundColorWrapper.style.cssText = `
            display: flex; align-items: center; gap: 8px; cursor: pointer;
            color: white; font-size: 13px; font-weight: bold;
        `;
        groundColorWrapper.innerHTML = '🎨 Bodenfläche:';
        const groundColorPicker = document.createElement('input');
        groundColorPicker.type = 'color';
        groundColorPicker.value = '#22c55e';
        groundColorPicker.style.cssText = `
            width: 32px; height: 28px; padding: 0; border: 2px solid rgba(255,255,255,0.3);
            border-radius: 6px; cursor: pointer; background: none;
        `;
        groundColorPicker.addEventListener('input', () => {
            groundMat.color.set(groundColorPicker.value);
        });
        groundColorWrapper.appendChild(groundColorPicker);

        overlayControls.appendChild(zoomBtn);
        overlayControls.appendChild(autoRotateBtn);
        overlayControls.appendChild(groundColorWrapper);
        overlayControls.appendChild(hintLabel);

        // Initial Auto-center Camera
        zoomBtn.click();

        // Animate
        function animate() {
            if (!state.isOrbitMode) return;
            requestAnimationFrame(animate);
            if (threeControls) threeControls.update();
            if (threeRenderer && threeScene && threeCamera) {
                threeRenderer.render(threeScene, threeCamera);
            }
        }
        animate();

        window.addEventListener('resize', onOrbitResize);
    }

    function onOrbitResize() {
        if (threeCamera && threeRenderer) {
            threeCamera.aspect = window.innerWidth / window.innerHeight;
            threeCamera.updateProjectionMatrix();
            threeRenderer.setSize(window.innerWidth, window.innerHeight);
        }
    }

    function closeOrbitMode() {
        state.isOrbitMode = false;
        document.getElementById('toggle-orbit').classList.remove('active');
        if (orbitContainer) orbitContainer.remove();
        window.removeEventListener('resize', onOrbitResize);

        // Clean up Three memory
        if (threeRenderer) {
            threeRenderer.dispose();
            threeRenderer.forceContextLoss();
        }
        threeScene = null;
        threeCamera = null;
        threeControls = null;
    }

    function loadThreeJS() {
        return new Promise((resolve, reject) => {
            if (window.THREE && window.THREE.OrbitControls) {
                return resolve();
            }
            const script = document.createElement('script');
            script.src = 'https://unpkg.com/three@0.128.0/build/three.min.js';
            script.onload = () => {
                const controlsScript = document.createElement('script');
                controlsScript.src = 'https://unpkg.com/three@0.128.0/examples/js/controls/OrbitControls.js';
                controlsScript.onload = resolve;
                controlsScript.onerror = () => {
                    console.error("Failed to load OrbitControls");
                    reject();
                };
                document.head.appendChild(controlsScript);
            };
            script.onerror = () => {
                console.error("Failed to load Three.js");
                reject();
            };
            document.head.appendChild(script);
        });
    }
});

