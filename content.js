// content.js
// --- CONFIGURACIÓN DE DEPURACIÓN ---
const DEBUG_MODE = false; // Cambia a true para ver los rastreadores en consola

function logDebug(mensaje) {
    if (DEBUG_MODE) console.log(mensaje);
}

// --- VARIABLES GLOBALES ---
let currentSongId = "";
let lyricsState = { text: chrome.i18n.getMessage("lyrics_buscando") || "Buscando letras...", isProcessed: false, attempts: 0 };
const MAX_ATTEMPTS = 10; 
let tiempoCambioCancion = 0; 
let elementoAudioVideoCache = null; 

logDebug("DEBUG: content.js se ha cargado correctamente en esta pestaña.");

// --- CACHÉ MULTIMEDIA ---
function obtenerElementoMultimedia() {
    if (elementoAudioVideoCache && document.contains(elementoAudioVideoCache)) {
        return elementoAudioVideoCache;
    }
    elementoAudioVideoCache = document.querySelector('video') || document.querySelector('audio');
    return elementoAudioVideoCache;
}

// --- ALGORITMO DE EXTRACCIÓN ---
function getLyricsFromPage() {
    const shelves = document.querySelectorAll('ytmusic-description-shelf-renderer');
    logDebug(`[DEBUG] Buscando letras. Se encontraron ${shelves.length} contenedores totales.`);
    
    let bestCandidate = null;
    let maxLines = 0;

    shelves.forEach((shelf, index) => {
        const esOculto = shelf.closest('[hidden]') || shelf.style.display === 'none' || shelf.offsetParent === null;
        
        if (esOculto) {
            logDebug(`[DEBUG] Contenedor ${index} detectado pero está oculto. Saltando.`);
            return; 
        }

        const content = shelf.querySelector('.description')?.innerText || "";
        const lineCount = (content.match(/\n/g) || []).length;
        
        logDebug(`[DEBUG] Contenedor ${index} visible. Saltos de línea: ${lineCount}. Longitud: ${content.length}`);

        //Filtro por número de líneas ya que al reproducir una canción desde la página del artista retornaba su biografía.
        if (lineCount > maxLines && lineCount > 10) {
            logDebug(`[DEBUG] Contenedor ${index} supera filtro (> 10 líneas). Marcado como mejor candidato.`);
            maxLines = lineCount;
            bestCandidate = content;
        }
    });

    logDebug(`[DEBUG] Resultado de getLyricsFromPage(): ${bestCandidate ? "LETRA ENCONTRADA" : "NULL"}`);
    return bestCandidate;
}

// --- CLICKER DE PESTAÑA "LETRA" ---
function activarPestañaLetras() {
    const tabs = document.querySelectorAll('div.tab-content.style-scope.tp-yt-paper-tab');
    tabs.forEach(tab => {
        const texto = tab.innerText.toLowerCase();
        if (texto.includes('letra') || texto.includes('lyric')) {
            const parentTab = tab.closest('tp-yt-paper-tab');
            if (parentTab && parentTab.getAttribute('aria-selected') !== 'true') {
                parentTab.click();
                logDebug("[Content Script] Clic automatizado en pestaña Letras.");
            }
        }
    });
}

// --- ESCUCHADOR CENTRAL DE MENSAJES ---
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    const video = obtenerElementoMultimedia();

    if (request.command === "GET_INFO") {
        
        if (request.shouldClickLyrics) {
            activarPestañaLetras();
        }

        const lyrics = getLyricsFromPage();

        // METADATOS DE LA CANCIÓN
        const meta = navigator.mediaSession?.metadata;
        const textoDesconocido = chrome.i18n.getMessage("js_desconocido");

        const songTitle = meta?.title || textoDesconocido;

        const songArtist = meta?.artist 
            ? (meta.album ? `${meta.artist} • ${meta.album}` : meta.artist) 
            : textoDesconocido;

        let coverUrl = "";
        if (meta?.artwork && meta.artwork.length > 0) {
            coverUrl = meta.artwork[meta.artwork.length - 1].src;
        }

        const songId = `${songTitle} - ${songArtist}`;

        const ahora = Date.now();

        // RESETEO DE ESTADOS AL CAMBIAR DE CANCIÓN
        if (songId !== currentSongId) {
            lyricsState = { 
                text: chrome.i18n.getMessage("lyrics_buscando"), 
                isProcessed: false, 
                attempts: 0 
            };
            currentSongId = songId;
            tiempoCambioCancion = ahora;
        }

        // SISTEMA INTELIGENTE DE EXTRACCIÓN Y REINTENTOS
        if (!lyricsState.isProcessed) { 
            if (ahora - tiempoCambioCancion > 1000) { 
                const rawLyrics = getLyricsFromPage();
                
                if (rawLyrics) {
                    lyricsState.text = rawLyrics;
                    lyricsState.isProcessed = true;
                    logDebug(`[Letras YT] Capturadas con éxito.`);
                } else {
                    lyricsState.attempts++;
                    if (lyricsState.attempts >= MAX_ATTEMPTS) {
                        lyricsState.text = chrome.i18n.getMessage("js_no_letras_disp"); 
                        lyricsState.isProcessed = true;
                    }
                }
            }
        }

        // ENVÍO DE RESPUESTA SÍNCRONA AL POPUP
        if (video) {
            sendResponse({
                title: songTitle,
                artist: songArtist,
                coverUrl: coverUrl,
                playing: !video.paused,
                currentTime: video.currentTime,
                totalTime: video.duration,
                percent: (video.currentTime / video.duration) * 100,
                volume: video.volume,
                isMuted: video.muted,
                lyrics: lyricsState.text,
                isLyricsProcessed: lyricsState.isProcessed
            });
        } else {
            sendResponse({ title: "Sin medios", artist: "", playing: false });
        }
        
        return false; 
    }

    // --- CONTROLES MULTIMEDIA ---
    if (request.command === "PLAY_PAUSE" && video) {
        video.paused ? video.play() : video.pause();
    }

    if (request.command === "NEXT") {
        document.querySelector('.ytmusicPlayerControlsNextButton button')?.click();
    }

    if (request.command === "PREV") {
        document.querySelector('.ytmusicPlayerControlsPreviousButton button')?.click();
    }

    // --- SINCRONIZACIÓN DE VOLUMEN (LINEAL) ---
    if (request.command === "SET_VOLUME" && video) {
        const ytmSlider = document.querySelector('input.ytSliderShapeVerticalSlider');
        const ytmMuteBtn = document.querySelector('.ytMusicMiniPlayerMuteButton button');

        if (request.volumeValue === 0) {
            // Si aún no está silenciado en la web, hacemos clic en su botón nativo para actualizar icono y estado
            if (!video.muted && ytmMuteBtn) {
                ytmMuteBtn.click();
            } else {
                video.muted = true;
            }
            if (ytmSlider) {
                ytmSlider.value = 0;
                ytmSlider.dispatchEvent(new Event('input', { bubbles: true }));
                ytmSlider.dispatchEvent(new Event('change', { bubbles: true }));
            }
        } else {
            // Si estaba silenciado en la web, lo des-silenciamos haciendo clic en su botón nativo
            if (video.muted && ytmMuteBtn) {
                ytmMuteBtn.click();
            } else {
                video.muted = false;
            }

            video.volume = request.volumeValue / 100;

            if (ytmSlider) {
                ytmSlider.value = request.volumeValue;
                ytmSlider.dispatchEvent(new Event('input', { bubbles: true }));
                ytmSlider.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }
    }

    // --- SINCRONIZACIÓN DE BARRA DE PROGRESO ---
    if (request.command === "SEEK_TO" && request.percentage !== undefined && video && video.duration) {
        video.currentTime = (request.percentage * video.duration) / 100;
    }
});