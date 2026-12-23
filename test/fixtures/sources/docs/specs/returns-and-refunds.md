# Returns and refunds

## Summary

A customer can send back what they do not want and gets the money back without writing to support. This document covers returns of physical products. Subscriptions are described in the family plan spec.

## Who can return what

Customers can return a product within 30 days of delivery. Baked goods, opened food and personalised products cannot be returned, except when they arrive damaged. The product page says so before the purchase.

A damaged product can be reported within 48 hours of delivery, with a photo. The customer does not have to send it back.

## Starting a return

The customer opens the order, picks the products and a reason, and gets a label as a PDF and as a QR code. A guest does the same from the tracking link. Support can start a return for a customer who calls.

The reasons are: does not fit, damaged, wrong product, changed my mind, other. A free text is optional and has at most 300 characters.

## Shipping costs

We pay for the return when the product was damaged or wrong. In every other case the customer pays 4.90 EUR, which is taken from the refund. Business customers follow their contract.

## Refunds

The refund goes to the payment method of the order, within five working days after the warehouse scanned the parcel. A customer can choose store credit instead, and then gets 10 percent on top. Store credit is valid for three years.

A partial refund is possible when a product comes back used. The warehouse proposes the amount, and support confirms it.

Vouchers used in the order are given back as vouchers, in proportion to the products that come back.

## Warehouse

The warehouse scans the label, checks the product and picks one of three results: as new, used, broken. Products that are as new go back to stock the same day. The scanner works offline and sends its results when it is online again.

## Fraud

A customer with more than ten returns in 90 days is shown to support before a new label is made. Nobody is blocked automatically.

## API

Partner shops start a return with `POST /api/v1/returns`. The response has the label and the id of the return. Webhooks tell the partner about each change of status. TODO: decide how long we retry a webhook that fails.

## Reports

Finance gets a CSV every Monday at 06:00 with the refunds of the week before, one line per product. The columns are fixed: order, product, reason, amount, currency, date.

## Accessibility

The return form works with a keyboard and a screen reader, and meets WCAG 2.2 level AA. An error is written next to the field, not only shown in red.

## Rollout

The first release is for customers in Germany. Austria follows four weeks later. The old form stays available for two months.
