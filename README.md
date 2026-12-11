# Meeting Meter

Meeting Meter is open-source software under the MIT License. The source files are included in the ZIP.

## Run the host app

1. Install Node.js 20 or newer from https://nodejs.org/.
2. Extract the downloaded ZIP, open a terminal in the extracted folder, and run `npm start`.
3. Open http://localhost:3000 on the host computer. Keep the terminal running for the meeting.
4. Put participant phones and the host on the same Wi-Fi, then have participants scan the QR or open the host’s network URL, choose **Join room**, and enter the displayed room ID. If prompted by the host firewall, allow Node.js on your private network.

The QR uses the host's LAN address when the host opens localhost. If your computer has several active network adapters, open the app using the Wi-Fi IP directly (for example http://192.168.1.20:3000). Networks that isolate devices may block the connection. To support participants off-network, run the server behind an HTTPS reverse proxy and set PUBLIC_ORIGIN to the external URL.

Select **Create room** from the homepage to open the host dashboard, or select **Join room** to enter a room ID. The host chooses a display currency before salaries are submitted and starts the timer. Each participant selects their own salary currency. BurnRate converts mixed currencies using a room-level snapshot of [Frankfurter’s reference exchange rates](https://frankfurter.dev/). The exchange-rate provider receives only a request for public rates. Everyone, including the host, uses the same QR code or invite link to enter their monthly salary. The app multiplies monthly salary by 12 and divides by 2,288 annual working hours (52 × 44), using [Singapore MOM’s hourly basic rate formula for monthly-rated employees](https://www.mom.gov.sg/employment-practices/hours-of-work-overtime-and-rest-days). The meeting estimate uses the basic rate without an overtime multiplier. Pausing freezes the cost. Starting the timer locks salary entry and fixes the rate for the meeting.

Participant salary submissions are anonymous and are combined immediately in memory. The server keeps a random retry receipt for each submission without linking it to an amount. The host dashboard shows the number of submissions. The app shows one fixed cost total after starting when at least four salaries were submitted. BurnRate applies one cryptographically random adjustment between −5% and +5% to all displayed costs in a room, including the final estimate. The adjustment is held constant so refreshing cannot average out the variance. Someone who already knows the other salaries and the duration may still be able to estimate an individual salary.

At the end, the host and participants who still have their join page connected receive the final combined cost once. The host can copy it to share. The result stays in the open page until it is left or refreshed. Closing the room deletes its in-memory state, including totals, receipts, and host access. The app saves no salary data to disk and has no salary database. Restarting the server clears all rooms. On local Wi-Fi the app uses HTTP. Use HTTPS when collecting real salary data, especially outside a trusted local network.

The browser may offer to install the host dashboard on supported devices when served over HTTPS. This installation is a shortcut to the running server. Participants use their regular browsers.

## Host and join rooms

Each host browser gets an independent room. Choose **New room** for a fresh ID and QR code. Share only the room ID or invite link. The separate host key stays in the host browser and is required for timer and settings changes. Anyone with the invite can submit a salary while the room is open.

## Private analytics

Analytics are disabled until `ANALYTICS_PASSWORD` is set to a randomly generated password of at least 24 characters. After deployment, open `/owner/analytics` over HTTPS and sign in with username `owner` and that password. The dashboard is unlinked and never returns individual IP hashes.

The dashboard covers the last 30 UTC days. Page visits include refreshes. Approximate visitors are counted by a keyed hash of the visitor IP, and repeat visitors are hashes seen on more than one day. The app stores no raw IPs, individual salaries, names, room IDs, or user agents in analytics. Room totals count creations, first timer starts, and closures after starting. Sample rooms are excluded from starts and completions.

On Render, add the password in **Environment**. For analytics that survive deploys and free-instance restarts, also configure `ANALYTICS_REDIS_URL` and `ANALYTICS_REDIS_TOKEN` using an Upstash Redis database's HTTPS REST URL and token. With neither storage setting configured, analytics use temporary in-memory counters. Redis keys expire 31 days after their last update. Changing the password changes the IP hashing key, so repeat visitors cannot be matched across a password rotation.

To omit your own activity, open the dashboard and select **Exclude this IP**. Future visits and room actions from that IP are skipped, including activity from others on the same IP. Earlier aggregate visit and room counts stay intact. The approximate unique and repeat-visitor metrics filter previously recorded hashes for excluded IPs. Exclusions are stored as keyed hashes, persist with Redis, and must be reapplied after a password or IP change.
