// client/qrJoin.js

/**
 * OFFLINE-CAPABLE QR / LAN URL JOIN MODAL
 * Fetches the laptop's detected LAN IPv4 address and offline-generated SVG QR codes
 * from `/api/server-info` so teammates' phones can scan the laptop screen to join
 * on either Protocol A or Protocol B — even on a hotspot with no internet access.
 */

window.ChatApp = window.ChatApp || {};

(function () {
    function initQrModal() {
        const modal = document.getElementById('qrModal');
        const openBtn = document.getElementById('openQrBtn');
        const closeBtn = document.getElementById('closeQrBtn');
        const protoABtn = document.getElementById('qrProtoABtn');
        const protoBBtn = document.getElementById('qrProtoBBtn');
        const svgBox = document.getElementById('qrSvgContainer');
        const urlText = document.getElementById('qrUrlText');

        let serverInfo = null;
        let selectedProto = 'a';

        function renderModalContent() {
            if (!serverInfo) {
                const fallbackUrl =
                    location.origin + (selectedProto === 'b' ? '/?proto=b' : '/?proto=a');
                urlText.textContent = fallbackUrl;
                svgBox.textContent = 'Open URL above on phone';
                return;
            }

            const targetUrl =
                selectedProto === 'b' ? serverInfo.urlProtoB : serverInfo.urlProtoA;
            const targetSvg =
                selectedProto === 'b' ? serverInfo.qrSvgB : serverInfo.qrSvgA;

            urlText.textContent = targetUrl;
            svgBox.innerHTML = targetSvg; // Safe: server-generated geometric <svg> path only
            protoABtn.style.borderColor = selectedProto === 'a' ? '#38bdf8' : '#334155';
            protoBBtn.style.borderColor = selectedProto === 'b' ? '#38bdf8' : '#334155';
        }

        async function loadServerInfo() {
            try {
                const res = await fetch('/api/server-info');
                if (res.ok) {
                    serverInfo = await res.json();
                }
            } catch (_) {
                // Fallback to location.origin if offline during fetch
            }
            renderModalContent();
        }

        openBtn.addEventListener('click', () => {
            modal.classList.add('open');
            loadServerInfo();
        });

        closeBtn.addEventListener('click', () => {
            modal.classList.remove('open');
        });

        modal.addEventListener('click', (e) => {
            if (e.target === modal) modal.classList.remove('open');
        });

        protoABtn.addEventListener('click', () => {
            selectedProto = 'a';
            renderModalContent();
        });

        protoBBtn.addEventListener('click', () => {
            selectedProto = 'b';
            renderModalContent();
        });
    }

    window.ChatApp.initQrModal = initQrModal;
})();