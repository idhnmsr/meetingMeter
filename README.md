# Meeting Meter

Meeting Meter is open-source software under the MIT License. The source files are included in the ZIP.

## Run the host app

1. Install Node.js 20 or newer from https://nodejs.org/.
2. Extract the downloaded ZIP, open a terminal in the extracted folder, and run `npm start`.
3. Open http://localhost:3000 on the host computer. Keep the terminal running for the meeting.
4. Put participant phones and the host on the same Wi-Fi, then have participants scan the QR or open the host’s network URL, choose **Join room**, and enter the displayed room ID. If prompted by the host firewall, allow Node.js on your private network.

The QR uses the host's LAN address when the host opens localhost. If your computer has several active network adapters, open the app using the Wi-Fi IP directly (for example http://192.168.1.20:3000). Networks that isolate devices may block the connection. To support participants off-network, run the server behind an HTTPS reverse proxy and set PUBLIC_ORIGIN to the external URL.

Select **Create room** from the homepage to open the host dashboard, or select **Join room** to enter a room ID. The host chooses a currency, optionally includes their own monthly salary, and starts the timer. Participants also enter monthly salaries. The app multiplies monthly salary by 12 and divides by 2,288 annual working hours (52 × 44), using [Singapore MOM’s hourly basic rate formula for monthly-rated employees](https://www.mom.gov.sg/employment-practices/hours-of-work-overtime-and-rest-days). The meeting estimate uses the basic rate without an overtime multiplier. Pausing freezes the cost. Starting the timer locks salary entry and fixes the rate for the meeting.

Participant salary submissions are anonymous and are combined immediately in memory. The server keeps a random retry receipt for each submission without linking it to an amount. The host can leave out their salary, enter it using the optional host field, or submit through the room QR as an anonymous participant. Use only one submission method. The app shows one fixed cost total after starting when at least four participant salaries were submitted. The host’s optional contribution does not count toward the minimum. Exact group totals can still reveal information to someone who already knows the other salaries.

At the end, the host and participants who still have their join page connected receive the final combined cost once. The host can copy it to share. The result stays in the open page until it is left or refreshed. Closing the room deletes its in-memory state, including totals, receipts, and host access. The app saves no salary data to disk and has no salary database. Restarting the server clears all rooms. On local Wi-Fi the app uses HTTP. Use HTTPS when collecting real salary data, especially outside a trusted local network.

The browser may offer to install the host dashboard on supported devices when served over HTTPS. This installation is a shortcut to the running server. Participants use their regular browsers.

## Host and join rooms

Each host browser gets an independent room. Choose **New room** for a fresh ID and QR code. Share only the room ID or invite link. The separate host key stays in the host browser and is required for timer and settings changes. Anyone with the invite can submit a salary while the room is open.
