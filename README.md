# Homebridge Deye Inverter

Shows a Deye hybrid inverter and its battery in Apple Home. The plugin reads them from Deye Cloud with the official API, so
it works with every logger which sends its data there. It cannot change a setting, because it only uses methods for reading.

It is made for the SUN-6K-SG06LP1-EU-BM2 with the battery SE-F5 Pro-C. Other single-phase and three-phase hybrid inverters
should work as well. The log tells if the cloud does not deliver some of the values.

## Requirements

- Homebridge 2.6 with access to the internet
- an inverter which already appears in the Deye Cloud app
- an application for the API, which is free:
  1. Sign in at [developer.deyecloud.com](https://developer.deyecloud.com/app) with your Deye Cloud account.
  2. Create an application. It only needs the permissions for monitoring stations and devices, but not *Commission Control*.
  3. Copy its App ID and App Secret.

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
      "password": "your password"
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

## Accessories

| Accessory | What it shows |
| --- | --- |
| Grid | A contact sensor which is open as long as there is electricity in the grid, and closed during a power outage. |
| Battery Temperature | A temperature sensor. Its details also contain the charge of the battery, whether it is charging, and whether it is low (less than 20 %). |
| Inverter Temperature | A temperature sensor. |

Apple Home can send a notification about a power outage: open the settings of the Grid sensor in Apple Home, tap *Status and
Notifications* and switch on *Activity Notifications*.

The log tells which failures and warnings Deye Cloud lists for the inverter.

Apple Home summarizes the climate of all rooms. To keep the battery and the inverter out of it, open the settings of their
sensors in Apple Home, tap *Status* and switch off *Include in Home Summaries*.

## Energy

HomeKit does not know watts and kilowatt-hours, but Matter does. The energy section of Apple Home can show these meters:

| Meter | Power | Energy | Also |
| --- | --- | --- | --- |
| House Energy, which is the consumption of the whole home | yes | consumed | voltage, frequency |
| Grid Energy | bought (+) or sold (−) | bought and sold | voltage, current, frequency |
| Battery Energy | charged (+) or discharged (−) | charged and discharged | voltage, current |
| Inverter Output | supplied (−) or taken, for example to charge the battery (+) | | voltage, current, frequency |

They need iOS 27 on the iPhone and on the home hub. Everything else works without them. To add them:

1. Open the *Child Bridge Config* of the plugin in the Homebridge UI, switch on the child bridge and Matter, and restart
   Homebridge.
2. Add an accessory in Apple Home and scan the Matter QR code from the same page. It is not the one for HomeKit. Apple Home
   warns that the accessory is not certified, which is normal for Homebridge.

## How current the values are

Loggers send their data every 1 to 5 minutes, and the plugin asks the cloud every 2 minutes. These are about 22000 of the
100000 requests which are free every month, and twice as many while there is an alert.

If the internet, the cloud or the logger fails, the accessories keep their last values for 20 minutes. After that, they do
not respond anymore, and the log tells why. So do not rely on the plugin when a power outage also stops your router.
