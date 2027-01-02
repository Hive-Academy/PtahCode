---
title: Remote Browser Access
description: Use the PtahCode desktop app from a phone or another browser on your Tailscale network.
---

# Remote Browser Access

Remote access lets you use the PtahCode desktop app from a browser on another device. The connection goes through your Tailscale network (tailnet).

## Requirements

- Install Tailscale on the computer that runs PtahCode. Sign in to Tailscale.
- Install Tailscale on the phone or other browser device. Sign in to the same tailnet.
- Turn on MagicDNS for your tailnet.
- PtahCode listens on plain HTTP at the loopback address. It needs no certificate there.
- For the tailnet address, Tailscale Serve manages the HTTPS certificate for you.

## Enable remote access

1. On the computer, open **Settings > Advanced**.
2. Go to the **Remote access** section.
3. Turn on **Allow remote access**.

The section shows the tailnet address for this computer.

## Pair a device

1. In the **Remote access** section, click **Pair a device**.
2. PtahCode shows a pairing code and an address.
3. On the phone, open that address in the browser.
4. Enter the pairing code. You can also enter a device name.
5. Select **Pair this device**.

The desktop app shows that the device is paired.

## Use PtahCode from a phone

1. On the phone, make sure that Tailscale is connected.
2. Open the same tailnet address in the browser.

The browser opens PtahCode. The work runs on the computer, not on the phone.

The browser keeps unsent message text so that a reload does not lose it. It removes the text when you send or clear it, close the chat, sign out in that browser, or pair the device again. Text older than 7 days is not restored, and it is deleted the next time you open PtahCode in that browser. If you turn off remote access on the computer, the text stays in each browser, also in a connected one, until that browser next connects to PtahCode. If you click **Sign out all devices** while a browser is offline, the text stays in that browser until it next connects.

## Sign out and disable

- To sign out the paired device, click **Sign out all devices** in the **Remote access** section.
- To stop all remote use, turn off **Allow remote access**. This also signs out all paired devices.

You can do both from a paired device after confirming the action.

## One device at a time

- You can pair only one device.
- Only one browser tab or connection can be live at a time.
- When you open a second tab or device, it takes over the connection.
- The older tab shows a message and a **Retry** button. Select **Retry** to take the connection back.
- To pair a different device, sign out all devices first. A device that paired but never connected does not count.
- There is no list of paired devices. You cannot remove a single device. **Sign out all devices** removes every paired device.

## Security model

- The host listens only on `127.0.0.1` (loopback) and on the Tailscale network.
- PtahCode never uses Tailscale Funnel. Remote access is not open to the public internet.
- A paired device can select **Full Auto** (`yolo`) and **Always allow**, with the same confirmations as the desktop.
- A pairing code is a password. Do not share it.
- A device token is a password. Do not share it.

### Residual risk

- The device token is a bearer credential. The browser keeps it in the storage for the PtahCode web address (origin).
- A person who can run code in that browser origin can use the token until you revoke it.
- A person who has a copy of that browser storage can also use the token until you revoke it.
- While devices are paired, keep the tailnet port for PtahCode only. The program that the port serves controls that origin.
- When you turn off remote access, PtahCode signs out every paired device.
- When PtahCode finds another program on that port, it signs out every paired device.

## Limits

A paired device can do the daily chat work of the desktop app. It can use Git, save files in the editor, rewind a session, and update the code index.

These limits apply:

- You can change approval settings and access for external MCP callers, including **Full Auto** and **Always allow**, with confirmation where required. See [Autopilot](/chat/autopilot/) for the approval modes.
- Adding a device stays on the desktop: pairing, pairing codes and links, and the manual address.
- No display of a saved API key. You can replace or remove a key.
- No new address for a provider with a saved key, unless you enter the API key again in the same save.
- No sign-in to a provider account with a browser or a CLI. Do the sign-in on the computer. You can sign out, rename and remove an account.
- No approval of a local connection for Pi. If the device says that it cannot load the models, load them on the computer first. That approval ends when the connection changes or the app restarts. A connection that you already allowed for Pi chats needs no new approval.
- No open, save or rewind of a file that can hold secrets, such as `.env`, or of a file outside the open folders. A new worktree cannot be in a folder that can hold secrets, such as `.ssh`.
- These file rules apply to the requests of the device. They do not limit an agent that you start from the device: the approval mode controls the agent.
- No external editor, separate **Git** window, or separate **Display** window. A file link opens in the app as text. The **Display** tab of the Command Center shows tables, charts and files.
- Some settings and tools stay on the desktop. The app hides them, or says that they are not available.

## Troubleshooting

- **The address does not open.** Make sure that Tailscale is connected on both devices. Make sure that MagicDNS is on.
- **The pairing code is refused.** The code expired or was used. Make a new code on the desktop.
- **The tab shows "Opened on another tab or device".** Another tab or device took over the connection. Select **Retry** to use PtahCode in this tab again.
- **The browser shows a certificate warning.** PtahCode needs an HTTPS certificate for the address that you open. Use the tailnet address that the desktop app shows.
- **Pairing fails after you entered the code.** The browser did not save the sign-in. Allow site storage for the address, make a new code on the desktop, and pair again. A device that never connected does not hold the pairing slot.

## Related

- [Remote machines](/workspace/remote-machines/)
- [Autopilot](/chat/autopilot/)
