# Homebridge Ruuvi Sensors

[![npm version](https://badge.fury.io/js/homebridge-ruuvi-sensors.svg)](https://badge.fury.io/js/homebridge-ruuvi-sensors)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](https://opensource.org/licenses/Apache-2.0)
[![npm downloads](https://img.shields.io/npm/dt/homebridge-ruuvi-sensors.svg)](https://www.npmjs.com/package/homebridge-ruuvi-sensors)

*(Scroll down for the Finnish version / Suomenkielinen ohje löytyy alempaa)*

A modern and highly optimized Homebridge Dynamic Platform plugin for [RuuviTag](https://ruuvi.com) sensors. 

This plugin brings your Ruuvi environment sensors into Apple HomeKit, providing real-time temperature, humidity, and battery level data, alongside beautiful historical graphs in the Eve app.

## Features
* **Two Data Sources:** Receive data locally via **Bluetooth (BLE)** or over the network using **Ruuvi Gateway Webhooks**. You can even use both simultaneously!
* **All Formats Supported:** Automatically parses Format 3 (RAWv1), Format 5 (RAWv2), Format 0xE1 (Extended Long Range), and **Encrypted Format 8** (Requires your device-specific decryption key).
* **Eve App History:** Integrated `fakegato-history` to log and display historical temperature and humidity data.
* **Dynamic Platform:** Adds and removes sensors seamlessly through the Homebridge UI without requiring manual config file edits.

## Prerequisites
* **Node.js:** version `>=22.0.0` or newer.
* **Homebridge:** version `^1.8.0` or `^2.0.0`.
* *(If using Bluetooth on Linux/Raspberry Pi)*: You must install Bluetooth dependencies for the `@abandonware/noble` library:
  ```bash
  sudo apt-get install bluetooth bluez libbluetooth-dev libudev-dev
  ```

## Installation
The easiest way to install and configure this plugin is via [Homebridge Config UI X](https://github.com/oznu/homebridge-config-ui-x).
1. Search for `homebridge-ruuvi-sensors` in the Homebridge UI Plugins tab and click **Install**.
2. Configure your sensors and data sources via the visual settings menu.

**CLI Installation:**
```bash
npm install -g homebridge-ruuvi-sensors
```

## Configuration Guide

### Option A: Local Bluetooth Scanning
Enable the **Bluetooth** option in the plugin settings. The plugin will use your Homebridge server's Bluetooth adapter to scan for nearby RuuviTags. 
* *Note for Mac users:* macOS hides BLE MAC addresses by default, but this plugin contains a custom workaround to extract the true MAC address directly from the Ruuvi broadcast payload.

### Option B: Ruuvi Gateway Webhook
1. Enable the **Gateway Webhook** option in the plugin settings and define a port (default: `8080`).
2. Open your Ruuvi Gateway local IP in your browser.
3. Go to **Settings -> Custom Server**.
4. Set the URL to `http://<YOUR_HOMEBRIDGE_IP>:<PORT>` (e.g., `http://192.168.1.100:8080`).
5. Ensure the data format is set to JSON.

### Option C: Shelly BLE Gateway (Ruuvi Gateway Simulator)

You can also use a compatible Shelly device as a lightweight, highly optimized BLE-to-Webhook bridge. 

The script below listens to nearby RuuviTag advertisements over Bluetooth and forwards them to Homebridge in the exact same JSON format as an official Ruuvi Gateway.

This is especially useful if:
- Your Homebridge server does not have Bluetooth.
- Your RuuviTags are far away from the Homebridge server.
- You already have a nearby Shelly Gen3 device installed.

#### Supported Shelly Devices
Works on Shelly devices that support custom scripting (mJS) and act as BLE observers.
Examples:
- Shelly Plus 1 / Shelly Plus Plug S
- Shelly Gen3 devices

#### Setup Instructions
1. Open your Shelly device web interface.
2. Go to **Settings -> Bluetooth** and ensure Bluetooth is enabled.
3. Go to **Scripts** and create a new script.
4. Paste the script below.
5. Change the `webhookUrl` to match your Homebridge server IP and plugin port.
6. Save, click **Start**, and toggle the **Enable** switch so the script runs automatically on boot.
7. Enable **Gateway Webhook** in the Homebridge plugin settings.

<details>
<summary><strong>Shelly Script Code (Click to expand)</strong></summary>

```javascript
// ====================================================================
// CONFIGURATION
// ====================================================================
const CONFIG = {
  // IMPORTANT: Replace with your Homebridge server's IP address and Webhook port.
  // NOTE: This is NOT your Homebridge UI port (e.g., 8581).
  // It is the specific "Webhook Port" you set in this plugin's settings.
  // Format: "http://[YOUR_HOMEBRIDGE_IP]:[WEBHOOK_PORT]"
  webhookUrl: "http://192.168.1.100:8080",

  // How often to send data to Homebridge (in milliseconds). 10000 = 10 seconds.
  sendIntervalMs: 10000,
};
// ====================================================================

let tagCache = {};

// Binary string to upper-case hex
function b2h(data) {
  let res = "";
  for (let i = 0; i < data.length; i++) {
    let hex = data.charCodeAt(i).toString(16);
    if (hex.length === 1) {
      hex = "0" + hex;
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
  if (typeof mfd !== "string" || mfd.length < 3) {
    return;
  }
  if (mfd.charCodeAt(0) !== 0x99 || mfd.charCodeAt(1) !== 0x04) {
    return;
  }

  // Shelly may report the address as "aa:bb:cc:dd:ee:ff 1" (address + type).
  // Keep only the address so it matches the MAC configured in Homebridge.
  let mac = result.addr.slice(0, 17).toUpperCase();
  tagCache[mac] = {
    "rssi": result.rssi,
    "data": b2h(mfd),
  };
}

// Data sender
function sendData() {
  let tagKeys = Object.keys(tagCache);
  if (tagKeys.length === 0) {
    print("No RuuviTags heard in the last interval. Waiting...");
    return;
  }

  let payload = { "data": { "tags": tagCache } };
  tagCache = {};

  Shelly.call(
    "HTTP.POST",
    { url: CONFIG.webhookUrl, body: JSON.stringify(payload), content_type: "application/json", timeout: 5 },
    function (res, errCode, errMsg) {
      if (errCode !== 0) {
        print("Webhook POST failed: ", errCode, " ", errMsg);
        return;
      }
      print("Sent ", tagKeys.length, " RuuviTag(s), HTTP ", res.code);
    },
  );
}

function init() {
  // Subscribing alone delivers nothing: a scan has to be running.
  // Reuse the device's own scanner if one is active, otherwise start a passive one.
  if (!BLE.Scanner.isRunning()) {
    let scanner = BLE.Scanner.Start({ duration_ms: BLE.Scanner.INFINITE_SCAN, active: false });
    if (!scanner) {
      print("Could not start the BLE scanner. Is Bluetooth enabled in Settings?");
      return;
    }
  }
  BLE.Scanner.Subscribe(scanCb);
  Timer.set(CONFIG.sendIntervalMs, true, sendData);
  print("Ruuvi Gateway Simulator started");
}

init();
```
</details>

#### Notes
- The script reuses the Shelly's own BLE scanner when one is already running (e.g. the Bluetooth gateway is on) and otherwise starts a passive scan. Subscribing without a running scan never delivers any results.
- Only Ruuvi manufacturer data is forwarded, as `99 04 ...` hex, the same bytes the plugin sees over local Bluetooth.
- The Shelly script console shows `Sent N RuuviTag(s), HTTP 200` every interval when everything works. If the POST fails, the error code is printed there.
- The script automatically filters and forwards all detected RuuviTags.
- Multiple Shelly devices can be used simultaneously for better coverage.

---

---

# Homebridge Ruuvi Sensors (Suomi)

Moderni ja optimoitu Homebridge-liitännäinen [RuuviTag](https://ruuvi.com)-antureille.

Tämä liitännäinen tuo Ruuvin ympäristöanturit Apple Koti -sovellukseen (HomeKit). Se näyttää reaaliaikaisen lämpötilan, ilmankosteuden ja pariston tason, minkä lisäksi se piirtää historiagraafeja Eve-sovelluksessa.

## Ominaisuudet
* **Kaksi tiedonkeruutapaa:** Vastaanota dataa paikallisesti **Bluetoothin (BLE)** kautta tai verkon yli **Ruuvi Gatewayn Webhookilla**. Voit käyttää myös molempia yhtaikaa!
* **Tuki kaikille dataformaateille:** Tunnistaa automaattisesti formaatit 3 (RAWv1), 5 (RAWv2), 0xE1 (Extended) sekä **salatun formaatti 8:n** (vaatii laitekohtaisen purkuavaimen).
* **Eve-historia:** Sisäänrakennettu `fakegato-history` tallentaa lämpötila- ja kosteushistorian Eve-älykotisovellusta varten.
* **Dynaaminen alusta:** Antureiden lisääminen ja poistaminen onnistuu helposti Homebridgen käyttöliittymästä ilman manuaalista konfiguraatiotiedostojen muokkausta.

## Vaatimukset
* **Node.js:** versio `>=22.0.0` tai uudempi.
* **Homebridge:** versio `^1.8.0` tai `^2.0.0`.
* *(Jos käytät Bluetoothia Linuxilla/Raspberry Pi:llä)*: Asenna Bluetooth-ajurit terminaalissa:
  ```bash
  sudo apt-get install bluetooth bluez libbluetooth-dev libudev-dev
  ```

## Asennus
Helpoin tapa asentaa on käyttää Homebridgen graafista käyttöliittymää (Config UI X).
1. Hae Liitännäiset-välilehdeltä `homebridge-ruuvi-sensors` ja paina **Asenna**.
2. Syötä anturiesi MAC-osoitteet ja nimet visuaalisen asetusvalikon kautta.

**Asennus komentoriviltä:**
```bash
npm install -g homebridge-ruuvi-sensors
```

## Käyttöönotto

### Vaihtoehto A: Paikallinen Bluetooth-skannaus
Kytke asetuksista **Bluetooth** päälle. Plugin alkaa automaattisesti kuunnella Homebridge-palvelimesi lähistöllä olevia antureita.
* *Huom. Mac-käyttäjille:* macOS piilottaa muiden laitteiden MAC-osoitteet tietoturvasyistä, mutta tämä plugin osaa poimia oikean MAC-osoitteen suoraan Ruuvin lähettämän datapaketin sisältä.

### Vaihtoehto B: Ruuvi Gateway Webhook
1. Kytke asetuksista **Gateway Webhook** päälle ja määritä portti (oletus: `8080`).
2. Mene selaimella Ruuvi Gateway -reitittimesi asetuksiin (laitteen paikallinen IP-osoite).
3. Avaa **Settings -> Custom Server**.
4. Syötä osoitteeksi `http://<HOMEBRIDGE_PALVELIMEN_IP>:<PORT>` (esim. `http://192.168.1.100:8080`).
5. Varmista, että tiedostomuotona on JSON.

### Vaihtoehto C: Shelly BLE Gateway (Ruuvi Gateway -simulaattori)

Voit käyttää yhteensopivaa Shelly-laitetta kevyenä ja erittäin suorituskykyisenä Bluetooth–Webhook-siltana.  

Alla oleva skripti kuuntelee lähialueen RuuviTag-mainospaketteja Bluetoothin kautta ja välittää ne Homebridgeen täsmälleen samassa JSON-muodossa kuin aito Ruuvi Gateway.

Tämä on hyödyllinen erityisesti silloin kun:
- Homebridge-palvelimessa ei ole Bluetoothia.
- RuuviTagit ovat liian kaukana Homebridge-palvelimesta.
- Käytössäsi on jo lähellä oleva Shelly Gen3 -laite.

#### Tuetut Shelly-laitteet
Toimii Shelly-laitteilla, jotka tukevat skriptausta (mJS) ja BLE-skannausta.
Esimerkkejä:
- Shelly Plus Plug S / Shelly Plus 1
- Shelly Gen3 -laitteet

#### Käyttöönotto
1. Avaa Shelly-laitteen selainkäyttöliittymä.
2. Mene kohtaan **Settings -> Bluetooth** ja varmista, että Bluetooth on päällä.
3. Mene kohtaan **Scripts** ja luo uusi skripti.
4. Liitä alla oleva koodi.
5. Vaihda `webhookUrl` vastaamaan Homebridge-palvelimesi IP-osoitetta ja porttia.
6. Tallenna koodi, paina **Start** ja laita **Enable**-kytkin päälle, jotta skripti käynnistyy automaattisesti sähkökatkojen jälkeen.
7. Ota pluginin asetuksista käyttöön **Gateway Webhook**.

<details>
<summary><strong>Shelly Script -koodi (Klikkaa auki)</strong></summary>

```javascript
// ====================================================================
// ASETUKSET
// ====================================================================
const CONFIG = {
  // TÄRKEÄÄ: Vaihda tähän Homebridge-palvelimesi IP-osoite ja Webhook-portti.
  // HUOM: Tämä EI ole Homebridgen käyttöliittymän portti (esim. 8581),
  // vaan tämän liitännäisen asetuksissa määritetty "Webhook Port".
  // Muoto: "http://[HOMEBRIDGE_IP]:[WEBHOOK_PORT]"
  webhookUrl: "http://192.168.1.100:8080",

  // Kuinka usein data lähetetään Homebridgeen (millisekunteina). 10000 = 10 sekuntia.
  sendIntervalMs: 10000,
};
// ====================================================================

let tagCache = {};

// Tavujono heksamerkkijonoksi
function b2h(data) {
  let res = "";
  for (let i = 0; i < data.length; i++) {
    let hex = data.charCodeAt(i).toString(16);
    if (hex.length === 1) {
      hex = "0" + hex;
    }
    res += hex;
  }
  return res.toUpperCase();
}

// Skannerin kuuntelija
function scanCb(event, result) {
  if (event !== BLE.Scanner.SCAN_RESULT || !result.advData) {
    return;
  }

  // Vain valmistajakohtainen data. Ruuvin valmistajatunnus 0x0499 lähetetään
  // little-endian-muodossa, joten data alkaa tavuilla 99 04.
  let mfd = BLE.GAP.ParseManufacturerData(result.advData);
  if (typeof mfd !== "string" || mfd.length < 3) {
    return;
  }
  if (mfd.charCodeAt(0) !== 0x99 || mfd.charCodeAt(1) !== 0x04) {
    return;
  }

  // Shelly voi ilmoittaa osoitteen muodossa "aa:bb:cc:dd:ee:ff 1" (osoite + tyyppi).
  // Otetaan vain osoite, jotta se vastaa Homebridgeen määritettyä MAC-osoitetta.
  let mac = result.addr.slice(0, 17).toUpperCase();
  tagCache[mac] = {
    "rssi": result.rssi,
    "data": b2h(mfd),
  };
}

// Lähetysfunktio
function sendData() {
  let tagKeys = Object.keys(tagCache);
  if (tagKeys.length === 0) {
    print("Ruuveja ei kuultu viime jaksolla. Odotetaan...");
    return;
  }

  let payload = { "data": { "tags": tagCache } };
  tagCache = {};

  Shelly.call(
    "HTTP.POST",
    { url: CONFIG.webhookUrl, body: JSON.stringify(payload), content_type: "application/json", timeout: 5 },
    function (res, errCode, errMsg) {
      if (errCode !== 0) {
        print("Webhook POST epäonnistui: ", errCode, " ", errMsg);
        return;
      }
      print("Lähetettiin ", tagKeys.length, " RuuviTagia, HTTP ", res.code);
    },
  );
}

function init() {
  // Pelkkä Subscribe ei tuota mitään: skannauksen on oltava käynnissä.
  // Käytetään laitteen omaa skanneria, jos se on päällä, muuten käynnistetään passiivinen skannaus.
  if (!BLE.Scanner.isRunning()) {
    let scanner = BLE.Scanner.Start({ duration_ms: BLE.Scanner.INFINITE_SCAN, active: false });
    if (!scanner) {
      print("BLE-skanneria ei voitu käynnistää. Onko Bluetooth päällä asetuksissa?");
      return;
    }
  }
  BLE.Scanner.Subscribe(scanCb);
  Timer.set(CONFIG.sendIntervalMs, true, sendData);
  print("Ruuvi Gateway -simulaattori käynnistetty");
}

init();
```
</details>

#### Huomioita
- Skripti käyttää Shellyn omaa BLE-skanneria, jos se on jo käynnissä (esim. Bluetooth gateway päällä), ja käynnistää muuten passiivisen skannauksen. Pelkkä Subscribe ilman käynnissä olevaa skannausta ei tuota tuloksia.
- Eteenpäin välitetään vain Ruuvin valmistajakohtainen data heksamuodossa `99 04 ...`, eli samat tavut, jotka liitännäinen näkee paikallisen Bluetoothin kautta.
- Shellyn skriptikonsoli näyttää `Lähetettiin N RuuviTagia, HTTP 200` joka jaksolla, kun kaikki toimii. Jos lähetys epäonnistuu, virhekoodi tulostuu sinne.
- Skripti välittää automaattisesti kaikki löytämänsä RuuviTagit.
- Voit käyttää useita Shelly-laitteita samanaikaisesti parantaaksesi Bluetooth-kattavuutta kotonasi.
```