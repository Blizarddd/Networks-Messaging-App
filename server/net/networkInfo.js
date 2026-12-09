// server/net/networkInfo.js

/**
 * NETWORK / LINK LAYER HELPER
 * Detects the laptop's active Wi-Fi or Hotspot LAN IPv4 address and prints
 * the join URLs + a scannable QR code so mobile phones on the same Wi-Fi
 * can discover and connect to the server immediately.
 */

const os = require('os');
const qrcode = require('qrcode-terminal');

/**
 * Scans all OS network interfaces and returns the best LAN IPv4 address.
 * Skips loopback (127.0.0.1) and virtual adapters (WSL, Hyper-V, VirtualBox)
 * whenever a real Wi-Fi / Hotspot LAN interface is available.
 */
function getLanIp() {
    const interfaces = os.networkInterfaces();
    const candidates = [];

    for (const [name, addrs] of Object.entries(interfaces)) {
        if (!addrs) continue;
        for (const addr of addrs) {
            const isIPv4 = addr.family === 'IPv4' || addr.family === 4;
            if (!isIPv4 || addr.internal) continue;

            const lowerName = name.toLowerCase();
            const isVirtual =
                lowerName.includes('vethernet') ||
                lowerName.includes('wsl') ||
                lowerName.includes('virtual') ||
                lowerName.includes('vmware') ||
                lowerName.includes('vbox');

            const isWiFiOrHotspot =
                lowerName.includes('wi-fi') ||
                lowerName.includes('wifi') ||
                lowerName.includes('wlan') ||
                lowerName.includes('local area connection*');

            candidates.push({
                name,
                address: addr.address,
                priority: isVirtual ? 0 : isWiFiOrHotspot ? 2 : 1,
            });
        }
    }

    candidates.sort((a, b) => b.priority - a.priority);
    return candidates.length > 0 ? candidates[0].address : '127.0.0.1';
}

/**
 * Prints the server startup banner and terminal QR code for mobile clients.
 */
function printStartupBanner(port) {
    const lanIp = getLanIp();
    const phoneUrlProtoA = `http://${lanIp}:${port}`;
    const phoneUrlProtoB = `http://${lanIp}:${port}/?proto=b`;
    const metricsUrl = `http://localhost:${port}/metrics`;

    console.log('\n============================================================');
    console.log('  CSEN 503 Real-Time Messaging Server is RUNNING');
    console.log('============================================================');
    console.log(`  Bound Interface     : 0.0.0.0:${port} (all network interfaces)`);
    console.log(`  Phone Join (Proto A): ${phoneUrlProtoA}`);
    console.log(`  Phone Join (Proto B): ${phoneUrlProtoB}`);
    console.log(`  Metrics Dashboard   : ${metricsUrl}`);
    console.log('------------------------------------------------------------');
    console.log('  Scan this QR code with your phone camera (same Wi-Fi/Hotspot):');
    qrcode.generate(phoneUrlProtoA, { small: true });
    console.log('============================================================\n');
}

module.exports = {
    getLanIp,
    printStartupBanner,
};