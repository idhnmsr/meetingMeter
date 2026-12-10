# Meeting Meter

Meeting Meter is open-source software under the MIT License. The source files are included in the ZIP.

## Run the host app

1. Install Node.js 20 or newer from https://nodejs.org/.
2. Extract the downloaded ZIP, open a terminal in the extracted folder, and run `npm start`.
3. Open http://localhost:3000 on the host computer. Keep the terminal running for the meeting.
4. Put participant phones and the host on the same Wi-Fi, then have participants scan the QR or open the host’s network URL, choose **Join room**, and enter the displayed room ID. If prompted by the host firewall, allow Node.js on your private network.

The QR uses the host's LAN address when the host opens localhost. If your computer has several active network adapters, open the app using the Wi-Fi IP directly (for example http://192.168.1.20:3000). Networks that isolate devices may block the connection. To support participants off-network, run the server behind an HTTPS reverse proxy and set PUBLIC_ORIGIN to the external URL.

The host chooses a currency, optionally includes their own monthly salary, and starts the timer. Participants also enter monthly salaries. The app multiplies monthly salary by 12 and divides by 2,080 annual working hours, based on 40 hours per week across 52 weeks. Pausing freezes the cost. New or edited salary entries change the rate from the time they are submitted.

Individual salaries are kept in server memory and cleared when the host ends the meeting. The host sees the combined rate and number of entries. Restarting the server clears meetings. On local Wi-Fi the app uses HTTP. Use HTTPS when collecting real salary data, especially outside a trusted local network.

The browser may offer to install the host dashboard on supported devices when served over HTTPS. This installation is a shortcut to the running server. Participants use their regular browsers.

## Host and join rooms

Each host browser gets an independent room. Choose **New room** for a fresh ID and QR code. Share only the room ID or invite link. The separate host key stays in the host browser and is required for timer and settings changes. Anyone with the invite can submit a salary while the room is open.
