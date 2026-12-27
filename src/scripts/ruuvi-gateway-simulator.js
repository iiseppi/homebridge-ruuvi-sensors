/* eslint-disable */
// ====================================================================
// CONFIGURATION
// ====================================================================
const CONFIG = {
  // IMPORTANT: Replace with your Homebridge server's IP address and Webhook port.
  // NOTE: This is NOT your Homebridge UI port (e.g., 8581).
  // It is the specific "Webhook Port" you set in this plugin's settings.
  // Format: "http://[YOUR_HOMEBRIDGE_IP]:[WEBHOOK_PORT]"
  // Example: "http://192.168.1.100:8080"
  webhookUrl: 'http://[YOUR_HOMEBRIDGE_IP]:[WEBHOOK_PORT]',

  // How often to send data to Homebridge (in milliseconds). 10000 = 10 seconds.
  sendIntervalMs: 10000,
};
// ====================================================================

let tagCache = {};

// Binary string to upper-case hex
function b2h(data) {
  let res = '';
  for (let i = 0; i < data.length; i++) {
    let hex = data.charCodeAt(i).toString(16);
    if (hex.length === 1) {
      hex = '0' + hex;
    }
    res += hex;
  }
  return res.toUpperCase();
}

// BLE scanner callback
function scanCb(event, result) {
  if (event !== BLE.Scanner.SCAN_RESULT || !result.advData) {
    return;
  }

  // Manufacturer-specific data only. Ruuvi's company id 0x0499 is sent
  // little-endian, so the data starts with the bytes 99 04.
  let mfd = BLE.GAP.ParseManufacturerData(result.advData);
  if (typeof mfd !== 'string' || mfd.length < 3) {
    return;
  }
  if (mfd.charCodeAt(0) !== 0x99 || mfd.charCodeAt(1) !== 0x04) {
    return;
  }

  // Shelly may report the address as "aa:bb:cc:dd:ee:ff 1" (address + type).
  // Keep only the address so it matches the MAC configured in Homebridge.
  let mac = result.addr.slice(0, 17).toUpperCase();
  tagCache[mac] = {
    'rssi': result.rssi,
    'data': b2h(mfd),
  };
}

// Data sender
function sendData() {
  let tagKeys = Object.keys(tagCache);
  if (tagKeys.length === 0) {
    print('No RuuviTags heard in the last interval. Waiting...');
    return;
  }

  let payload = { 'data': { 'tags': tagCache } };
  tagCache = {};

  Shelly.call(
    'HTTP.POST',
    { url: CONFIG.webhookUrl, body: JSON.stringify(payload), content_type: 'application/json', timeout: 5 },
    function (res, errCode, errMsg) {
      if (errCode !== 0) {
        print('Webhook POST failed: ', errCode, ' ', errMsg);
        return;
      }
      print('Sent ', tagKeys.length, ' RuuviTag(s), HTTP ', res.code);
    },
  );
}

function init() {
  // Subscribing alone delivers nothing: a scan has to be running.
  // Reuse the device's own scanner if one is active, otherwise start a passive one.
  if (!BLE.Scanner.isRunning()) {
    let scanner = BLE.Scanner.Start({ duration_ms: BLE.Scanner.INFINITE_SCAN, active: false });
    if (!scanner) {
      print('Could not start the BLE scanner. Is Bluetooth enabled in Settings?');
      return;
    }
  }
  BLE.Scanner.Subscribe(scanCb);
  Timer.set(CONFIG.sendIntervalMs, true, sendData);
  print('Ruuvi Gateway Simulator started');
}

init();
