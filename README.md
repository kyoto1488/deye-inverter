# Homebridge Deye Inverter

Shows a Deye hybrid inverter and its battery in Apple Home. There are two ways to read them:

- from Deye Cloud with the official API, which works with every logger that sends its data there
- over Bluetooth LE directly from the logger, which needs no internet and is much more current

The plugin cannot change a setting, because it only uses methods for reading.

It is made for the SUN-6K-SG06LP1-EU-BM2 with the battery SE-F5 Pro-C. Other single-phase and three-phase hybrid inverters
should work with the cloud as well. The log tells if the cloud does not deliver some of the values.

## Requirements

- Homebridge 2.6 with access to the internet
- an inverter which already appears in the Deye Cloud app
- an application for the API, which is free:
  1. Sign in at [developer.deyecloud.com](https://developer.deyecloud.com/app) with your Deye Cloud account.
  2. Create an application. It only needs the permissions for monitoring stations and devices, but not *Commission Control*.
  3. Copy its App ID and App Secret.

[Bluetooth](#bluetooth) has some more requirements.

## Installation

Search for *Deye Inverter* on the plugins page of the Homebridge UI, or run this command:

```shell
npm install -g @kyoto1488/homebridge-deye-inverter
```

## Configuration

The settings page of the plugin in the Homebridge UI asks for everything. This is the same as text:

```json
{
  "platforms": [
    {
      "platform": "DeyeHybrid",
      "name": "Deye Inverter",
      "region": "eu",
      "appId": "202400000000000",
      "appSecret": "0123456789abcdef",
      "login": "someone@example.com",
      "password": "your password",
      "timeZone": "Europe/Berlin",
      "logLevel": "info",
      "bluetooth": {
        "enabled": true,
        "mac": "a1:b2:c3:04:e5:f6",
        "interval": 30
      }
    }
  ]
}
```

| Option | Meaning |
| --- | --- |
| `name` | The name of the plugin in the log. |
| `region` | The data center of your account: `eu` (Europe, Africa, Asia-Pacific), `us` (America) or `india`. |
| `appId`, `appSecret` | They belong to your application. |
| `login` | The email address or the user name of your Deye Cloud account. |
| `password` | The password of your Deye Cloud account. Only its SHA-256 hash is sent, as the API requires it. |
| `serialNumber` | Only needed if there are several inverters in your account. |
| `timeZone` | The camera shows in it when a power outage has begun. Without it, that is the time zone of the computer on which Homebridge runs, and servers often use UTC. |
| `logLevel` | How much the plugin writes into [the log](#the-log): `error`, `warn`, `info` or `debug`. The default is `info`. |
| `bluetooth.enabled` | Whether the inverter is read over Bluetooth. Deye Cloud is then only used when that does not work. |
| `bluetooth.mac` | The MAC address of the logger, with or without colons. |
| `bluetooth.interval` | How often the inverter is read over Bluetooth, in seconds. The default is 30, and 5 is the minimum. |

## Bluetooth

This is what you need:

- a single-phase hybrid inverter with a logger whose Bluetooth name begins with `AP_`, like the one which is built into the
  SUN-6K-SG06LP1-EU-BM2
- Homebridge on Linux, and a Bluetooth adapter within reach of the inverter
- BlueZ, the Bluetooth service of Linux. Ubuntu Server does not contain it:

  ```shell
  sudo apt install bluez
  ```

The command `bluetoothctl show` should tell `Powered: yes`, otherwise `bluetoothctl power on` switches the adapter on. Homebridge
needs no additional rights, and nobody has to pair with the logger. The Deye app shows the MAC address in the details of the
logger as *Module MAC Address*. This command finds it as well:

```shell
bluetoothctl --timeout 15 scan le | grep AP_
```

The plugin connects to the logger for every reading and disconnects afterwards, which takes 5 to 10 seconds altogether. The next
reading never begins before the last one has ended, even if the interval is shorter.

Connections fail now and then, and with a weak signal most of them do. That is why the plugin tries it again and again. If
nothing has worked for 2 minutes, the log contains an error, and the plugin also reads Deye Cloud every 2 minutes until
Bluetooth works again. This command shows how strong the signal of the logger is:

```shell
bluetoothctl --timeout 15 scan le | grep -i a1:b2:c3:04:e5:f6
```

An RSSI of about -70 is good. Below -85 many connections fail, so the adapter should be closer to the inverter. A USB extension
cable can help as well, because USB 3 ports disturb Bluetooth. With the log level `debug`, the log contains every attempt which
has failed.

The logger only accepts one connection at a time, and it does not send anything to Deye Cloud as long as somebody is connected.
An interval of 30 seconds should leave enough time for that. If it is much shorter, the data in the cloud and in the Deye app
may become outdated.

The plugin only sends the command `AT+INVDATA` with the Modbus function 3, which reads registers. It does not contain any code
for writing them.

## Accessories

| Accessory | What it shows |
| --- | --- |
| Grid | A contact sensor which is open as long as there is electricity in the grid, and closed during a power outage. |
| Energy | A camera which shows the picture below. Its details also contain the charge of the battery, whether it is charging, and whether it is low (less than 20 %). |

Apple Home can send a notification about a power outage: open the settings of the Grid sensor in Apple Home, tap *Status and
Notifications* and switch on *Activity Notifications*.

The log tells which failures and warnings the inverter has. Over Bluetooth these are only codes like `F35`, and the manual of the
inverter explains them.

## The camera

HomeKit has nothing for electricity, so the plugin draws a picture and shows it as a camera:

- whether there is electricity in the grid, and since when there is none
- how much comes from the grid and from the battery, and how much the house consumes
- the charge of the battery, and how much time is left until it is full, or during a power outage until it is empty
- the temperatures of the battery and of the inverter

Everything moves as soon as you open the camera. Among the other accessories, Apple Home shows a still picture and asks for a
new one about every 10 seconds. The texts are Russian.

The beginning of a power outage comes from the alert of Deye Cloud. If there is none, it is the moment when the plugin has
noticed the outage.

The remaining time is an estimate: the ampere-hours which are missing or left, divided by the current at this moment. Every
reading brings a new one, so the time follows the consumption: it drops when somebody boils water and rises again afterwards.
The last percents of a charge can take longer. Empty means the charge at which the inverter switches off, which is one of its
settings. The plugin reads it as well, but Deye Cloud does not know it for every inverter. Then the plugin uses the last one
which it has read over Bluetooth, or else 10 %.

The video needs FFmpeg, which is installed together with the plugin. But npm 12 and later skip that unless you allow it: add
`"allowScripts": { "ffmpeg-for-homebridge": true }` to the `package.json` in the storage folder of Homebridge, which also
contains the `config.json`, and install the plugin again. Without it, the plugin uses the FFmpeg of your computer, if there is
one.

## Energy

HomeKit does not know watts and kilowatt-hours, but Matter does. The energy section of Apple Home can show these meters:

| Meter | Power | Energy | Also |
| --- | --- | --- | --- |
| House Energy, which is the consumption of the whole home | yes | consumed | voltage, frequency |
| Grid Energy | bought (+) or sold (−) | bought and sold | voltage, current, frequency |
| Battery Energy | charged (+) or discharged (−) | charged and discharged | voltage, current |

They need iOS 27 on the iPhone and on the home hub. Everything else works without them. To add them:

1. Open the *Child Bridge Config* of the plugin in the Homebridge UI, switch on the child bridge and Matter, and restart
   Homebridge.
2. Add an accessory in Apple Home and scan the Matter QR code from the same page. It is not the one for HomeKit. Apple Home
   warns that the accessory is not certified, which is normal for Homebridge.

## How current the values are

Over Bluetooth, the values are hardly older than the interval, which is 30 seconds by default.

Loggers send their data to Deye Cloud every 1 to 5 minutes, and the plugin asks the cloud every 2 minutes. These are about 22000
of the 100000 requests which are free every month, and twice as many while there is an alert.

If the inverter cannot be read at all, the accessories keep their last values for 20 minutes. After that, they do not respond
anymore, and the log tells why. So do not rely on the cloud when a power outage also stops your router.

## The log

The option `logLevel` decides what the plugin writes. Every level also includes the ones above it:

| Level | What it contains |
| --- | --- |
| `error` | What does not work, for example Bluetooth. |
| `warn` | What needs attention, for example a failure which the inverter reports. |
| `info` | One line for every reading: where it comes from, how long it took and the most important values. |
| `debug` | Every request and its complete answer. Homebridge itself does not have to run in debug mode for that. |

This is a reading with the level `debug`, whose last line is also there with `info`:

```text
[debug] Bluetooth: connecting to A1:B2:C3:04:E5:F6
[debug] Bluetooth: connected after 1.4 s
[debug] Bluetooth → AT+INVDATA=8,01030048007B85FF (registers 72 to 194)
[debug] Bluetooth ← after 1.1 s: +ok=0103F603FF0000032B0000005B0000064C...
[debug] Bluetooth: disconnected after 2.2 s
[debug] Bluetooth has delivered {"state":{"measuredAt":1800000000000,"problems":[],"gridConnected":true,...
Bluetooth has answered in 5.2 s: grid 1250 W, house 350 W, battery 76 %, charging with 900 W
```

The Homebridge UI only keeps the last part of a long log. With `debug` and an interval of 15 seconds, that can be less than half
an hour, so switch it on only as long as you need it.

The log never contains your Deye Cloud account, the application or the location of your station. But it does contain the serial
number of the inverter and the MAC address of the logger.
