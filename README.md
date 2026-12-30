# Lookout

Stock research with a built-in agent that watches prices and news around the clock, explains each stock in plain English, and warns you when something goes wrong. It does not buy or sell anything.

## Run it

Needs Node 22.1 or newer. There is nothing to install.

    npm start        # then open http://localhost:3000
    npm test

The agent runs in the server, so it keeps watching with the page closed, for as long as the server is running. Your watch list and past warnings are saved in `data/`.

## Use real prices and news

By default the market is invented. For real US prices and headlines, create a free account at [Alpaca](https://alpaca.markets) and start with its keys:

    ALPACA_KEY_ID=... ALPACA_SECRET_KEY=... npm start

You can then look up any US ticker from the page. `XAU` (gold) is followed through GLD, a fund that holds gold, because Alpaca has no spot gold price; its share price is a fraction of the price of an ounce. Prices and news are checked every 15 seconds.

| Variable | Meaning |
| --- | --- |
| `SYMBOLS` | Starting watch list, such as `AAPL,MSFT,SPY`. Used on the first run only. |
| `PORT`, `HOST` | Where to listen. Default `127.0.0.1:3000`. |
| `LOOKOUT_PASSWORD` | Required if `HOST` is not this computer. Put HTTPS in front of it. |
| `DATA_DIR` | Where data is saved. Default `data/`. |

## What the agent does

- **Warns** when a stock falls 5% in a day, when your whole list falls 3% on average, or when fresh bad news lands. You can change both percentages.
- **Searches** the whole US market for big movers you are not watching (from Alpaca's list, skipping shares under $5).
- **Sums up** your list in a running market note.
- **Explains** each stock: today's move against its usual one, month and year change, distance from its high, worst fall, risk and latest headline.
- **Forecasts** a likely price range, live and a month out, side by side for every stock. The page keeps score of the live forecasts.

## What it cannot do

- **Predict direction.** In the simulated tests its up-or-down call was right about half the time, the same as a coin flip.
- **Understand news deeply.** Headlines are scored from a word list in `public/engine/news.js`.
- **Reach you when the page is closed.** Warnings are recorded but not sent by email or phone.
- **Look at company finances.** It uses prices and headlines only, not earnings or valuation.
- **Serve several people.** There is one shared watch list and no sign-up. Showing market data to the public also needs a data licence that allows it.

## Layout

- `public/engine/`: agent, news scoring and invented market, shared by server and browser
- `server/`: web server and Alpaca feed
- `public/`: the page. Opened without the server's marker, it runs a self-contained demo.
