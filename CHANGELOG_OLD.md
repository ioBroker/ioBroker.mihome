# Older changes
## 2.0.0 (2026-09-10)
* (@GermanBluefox) The adapter was refactored to TypeScript and the configuration was migrated to JsonConfig
* (@GermanBluefox) __Breaking:__ Node.js >= 22, js-controller >= 6.0.11 and admin >= 7 are required now
* (@GermanBluefox) The reports of the curtain are no longer written into a `state` object that does not exist
* (@GermanBluefox) Fixed the `open`, `close` and `stop` states of the curtain: the reported status was never evaluated

## 1.4.0 (2022-03-10)
* (drtsb) Added two new aqara devices and some missing icons
* (VLGorskij) fixed the error messages for some states
* (Apollon77) Catch some errors reported by Sentry and users

## 1.3.7 (2021-01-22)
* (Apollon77) Prevent a crash case (Sentry IOBROKER-MIHOME-A)

## 1.3.6 (2020-09-25)
* (VLGorskij) Added new device QBKG24LM

## 1.3.5 (2020-09-17)
* (Apollon77) Fix crash cases (Sentry IOBROKER-MIHOME-1..4)

## 1.3.4 (2020-08-31)
* (Alan) Fixed the crash for non existing attributes

## 1.3.3 (2020-08-26)
* (bluefox) Sentry is activated

## 1.3.2 (2020-08-25)
* (VLGorskij) Added ac-partner.v3 support
* (bluefox) Added compact mode

## 1.3.1 (2020-08-19)
* (Diginix) Fixed calculation for sensor's battery percentage

## 1.3.0 (2020-01-16)
* (algar42) Ability to add devices with a missing model by their SID ([e.g. for Aqara two-channel relay](https://github.com/algar42/ioBroker.mihome#usage))

## 1.2.9 (2019-11-15)
* (Diginix) Fixed pressure range and values of Aqara weather sensor

## 1.2.8 (2019-07-18)
* (SchumyHao) Change a curtain and gateway light role that making them can be detected by type-detector

## 1.2.7 (2019-06-25)
* (SchumyHao) Add several devices support for protocol 2.0.x

## 1.2.6 (2019-03-04)
* (Diginix) Improved calculation for sensor's battery percentage

## 1.2.5 (2019-01-24)
* (Vanwards) Added long click for Aquara wall switch

## 1.2.4 (2019-01-15)
* (SchumyHao) Add Chinese support

## 1.2.3 (2018-10-23)
* (goohnie) New wall switch was added

## 1.2.0 (2018-10-12)
* (bluefox) refactoring

## 1.1.2 (2018-10-08)
* (bluefox) New button switch was added

## 1.1.1 (2018-09-23)
* (bluefox) Fixed the creation of new devices

## 1.1.0 (2018-09-13)
* (bluefox) New devices added:  sensor_switch.aq3, ctrl_ln1.aq1, ctrl_ln2.aq1, sensor_cube.aqgl01, remote.b286acn01, vibration, wleak1, lock_aq1
* (bluefox) Names will be taken from gateway

## 1.0.7 (2018-06-25)
* (bluefox) The heartbeat timeout and the re-connection interval settings were added

## 1.0.6 (2018-05-26)
* (bluefox) Added new Aqara cube sensor

## 1.0.5 (2018-03-05)
* (bluefox) Xiaomi Aqara Wall Switch LN Double was added

## 1.0.4 (2018-01-21)
* (bluefox) The alarm state was fixed.

## 1.0.3 (2018-01-21)
* (bluefox) Invalid temperature values will be ignored

## 1.0.2 (2018-01-14)
* (bluefox) Ignore unknown state of sensors

## 1.0.0 (2018-01-05)
* (bluefox) Do not overwrite the names
* (bluefox) Ready for Admin3

## 0.3.3 (2017-11-26)
* (bluefox) Allow multiple mihome gateways

## 0.2.4 (2017-11-04)
* (bluefox) Add aqara water sensor

## 0.2.3 (2017-09-22)
* (bluefox) Remove "." from id of the device

## 0.2.2 (2017-08-01)
* (bluefox) Set after 300ms doublePress to false by Temperature Sensor\nAllow control of Plug

## 0.2.1 (2017-07-29)
* (bluefox) Implement double click on the temperature sensor

## 0.2.0 (2017-07-18)
* (bluefox) fix battery level

## 0.1.4 (2017-06-09)
* (bluefox) add cube
* (bluefox) remove voltage by gateway

## 0.1.1 (2017-06-06)
* (bluefox) Initial commit
