# Notifications

This spec says which messages the shop sends to customers, through which channel, and when. It covers email, push and SMS.

## Goals

Customers hear about their orders without asking support. They never get a message they did not expect, and they can turn off everything that is not about an order they placed.

## Channels

Email is the default channel. Push notifications go to people who installed the app and allowed them. SMS is used for one message only: the parcel arrives within two hours. We do not send WhatsApp messages.

Every message exists as an email, so a person without the app misses nothing. When a push notification was opened, the email about the same event is not sent.

## Messages about an order

| Event | Email | Push | SMS |
| --- | --- | --- | --- |
| Order placed | yes | no | no |
| Order shipped | yes | yes | no |
| Parcel arrives within two hours | no | yes | yes |
| Order delivered | no | yes | no |
| Refund sent | yes | no | no |

An order message cannot be turned off, because the customer needs it as a record.

## Marketing messages

Marketing needs an opt-in with a confirmation by email. We send at most two marketing emails a week, and none between 20:00 and 08:00 in the time zone of the customer. Every one has an unsubscribe link that works with one click and without signing in.

A customer who has not opened a marketing email for six months is asked once whether to go on. Without an answer, the shop stops.

## Back in stock

A customer can ask for a message when a product is available again. The shop sends one email to the first 200 people on the list, then to the next 200 an hour later, so that nobody arrives at an empty shelf. The request expires after 60 days.

## Languages

Messages are sent in the language the customer chose in the profile, or else in the language of the order. We support English, German, French and Polish. A text that is missing in a language falls back to English.

## Sender

Order messages come from `orders@shop.example.com`, and replies reach support. Marketing comes from `hello@shop.example.com`.

TBD: the sender of messages about a security problem, such as a new sign-in.

## Delivery and retries

The mail provider reports bounces. After three hard bounces, the address is marked as broken, and the next page the customer opens asks for a new one. A message is given up after 24 hours. The code is in `app/notifications/` and `app/mailers/`.

## Preferences page

The page lists every kind of message with a switch for each channel. A switch that cannot be turned off is shown as locked, with the reason next to it. Changes are saved at once, without a button.

## Measuring

We count sent, delivered, opened and clicked for marketing messages. For order messages we count only sent and delivered, and we do not track opens.

## Open questions

1. How long do we keep the log of sent messages?
2. Do we group several shipped notifications of one order into one?

   Support sees complaints about four messages for one order.
3. Who approves the wording of an outage message? **Answer:** Priya, with Alex as the deputy.
