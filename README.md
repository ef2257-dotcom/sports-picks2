# Lookout

A stock trading desk with a built-in agent that watches prices and news around the clock, forecasts a likely price range, and protects your holdings. **It trades practice money only.**

## Run it

Needs Node 22.1 or newer. There is nothing to install.

    npm start        # then open http://localhost:3000
    npm test

The agent runs in the server, so it keeps watching with the page closed, for as long as the server is running. Your account is saved in `data/`.

## Use real prices and news

By default the market is invented. For real US prices and headlines, create a free account at [Alpaca](https://alpaca.markets) and start with its keys:

    ALPACA_KEY_ID=... ALPACA_SECRET_KEY=... SYMBOLS=AAPL,MSFT,SPY npm start

Prices and news are checked every 15 seconds. Trades are still practice trades, recorded here and never sent to Alpaca.

| Variable | Meaning |
| --- | --- |
| `PORT`, `HOST` | Where to listen. Default `127.0.0.1:3000`. |
| `LOOKOUT_PASSWORD` | Required if `HOST` is not this computer. Put HTTPS in front of it. |
| `DATA_DIR` | Where the account is saved. Default `data/`. |

## What the agent does

| It sees | It does |
| --- | --- |
| A stock falls 8% from its peak | Sells all of it |
| Fresh bad news, and the forecast leans down | Sells half |
| The account falls 10% from its best | Moves everything to cash |
| One stock is over 40% of the account | Suggests trimming; never does this on its own |

You choose whether it warns, asks, or sells for you, and you can change the percentages. It never buys. It will not automatically sell after a jump of more than 35% in one step, which is usually a share split or bad data.

## What it cannot do

- **Predict the market.** The likely range is a volatility estimate. In the tests its up-or-down call is right about half the time, which is what a coin flip gets. The page shows the running score.
- **Guarantee against loss.** Prices can drop past a limit before a sale, especially overnight.
- **Understand news deeply.** Headlines are scored from a word list in `public/engine/news.js`.
- **Serve several people.** There is one account and no sign-up.
- **Adjust for share splits or dividends.**

## Before real money

Holding customers' money or placing their trades is regulated; in the US that generally means registering as a broker-dealer or working through one that is. The usual route is a licensed partner with an API. An agent that trades for customers can also count as investment advice. Speak to a securities lawyer before taking real customers.

## Layout

- `public/engine/`: account, agent, news scoring and invented market, shared by server and browser
- `server/`: web server and Alpaca feed
- `public/`: the page. Opened without the server's marker, it runs a self-contained demo.
