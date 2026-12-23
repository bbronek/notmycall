# Product search

## Purpose

People find a product by typing a few letters. Two thirds of the orders start with a search.

## The search box

The box is at the top of every page, also on phones. Suggestions appear after the second letter, at most eight, and products come before categories. The Enter key opens the full result page. Escape closes the suggestions.

## Matching

Search looks at the name, the ingredients and the category of a product, and at the texts in the language of the page. One typing error is forgiven in words of four letters or more. Accents do not matter, so "creme" finds "crème". Search never looks at reviews.

## Ranking

Exact matches of the name come first, then products that are in stock, then the most sold of the last 30 days. Products that are sold out are shown at the end, not hidden. Nobody can pay for a better place.

## Filters

People can filter by category, price, allergens and delivery day. Filters show how many products are left. The allergen filter excludes: choosing "nuts" hides everything that contains nuts. The chosen filters are part of the address of the page, so a result can be shared.

## No results

When nothing matches, the page shows the closest product name as a suggestion, and the ten most sold products below. The words that found nothing are listed for the catalog team every week.

## Speed

Suggestions arrive within 150 ms for 95 percent of the requests, and the result page within 400 ms. The index is updated within one minute after a product changes.

## Privacy

Search words are stored without the customer id and without the IP address, for 90 days. They are never passed to advertisers.

## Admin tools

The catalog team can add synonyms, such as "roll" and "bun", and pin up to three products to the top for one search word. A pin ends after at most four weeks. The tools live in `app/search/admin`.

## Limits

Search shows 24 products per page and at most 1,000 results. A visitor can send 60 searches a minute. Above that, the shop answers with the status 429.

## Out of scope

Search by photo, search by voice and personal ranking are not part of this version.
