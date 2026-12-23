# Feature Specification: Guest checkout

**Feature Branch**: `001-guest-checkout`

**Created**: 2026-03-02

**Status**: Draft

**Input**: User description: "Let people buy without creating an account"

## User Scenarios & Testing *(mandatory)*

<!-- User stories should be PRIORITIZED as user journeys ordered by importance. TODO: remove this comment. -->

### User Story 1 - Buy without an account (Priority: P1)

A first-time visitor puts products in the cart, gives an email address and a delivery address, pays and gets a confirmation by email. At no point does the shop ask for a password.

**Why this priority**: 38 percent of visitors leave at the sign-up step.

**Independent Test**: Can be fully tested by placing an order in a private browser window.

**Acceptance Scenarios**:

1. **Given** a cart with two products, **When** the visitor chooses to continue as a guest, **Then** the form asks for an email address, a name and a delivery address.
2. **Given** a guest who typed an email address that belongs to an account, **When** they continue, **Then** the shop offers to sign in but lets them go on as a guest.
3. **Given** a guest order that was paid, **When** the confirmation page opens, **Then** it offers to create an account with one more field, the password.

### User Story 2 - Follow a guest order (Priority: P2)

A guest opens the link in the confirmation email and sees where the parcel is, without signing in.

**Why this priority**: Half of the support tickets ask where an order is.

**Independent Test**: Can be tested by opening the link on another device.

**Acceptance Scenarios**:

1. **Given** a confirmation email, **When** the guest opens the tracking link, **Then** the page shows the status, the items and the carrier.
2. **Given** a tracking link older than 90 days, **When** someone opens it, **Then** the page asks for the email address and sends a new link.

### User Story 3 - Turn a guest into a customer (Priority: P3)

A guest who creates an account later finds the earlier orders in it.

**Acceptance Scenarios**:

1. **Given** three guest orders with one email address, **When** the owner of that address creates an account and confirms it, **Then** all three orders appear in the order history.

### Edge Cases

- What happens when the payment fails? The cart stays as it was, and the guest can pay again within 30 minutes. The stock stays reserved during that time.
- What happens when a guest mistypes the email address? The confirmation page shows the address and lets the guest correct it once.
- What happens when a product sells out during the payment? The payment is cancelled, and the guest sees which product is gone.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST let a visitor place an order with an email address, a name and a delivery address, and no password.
- **FR-002**: System MUST NOT create an account, a profile or a marketing subscription for a guest.
- **FR-003**: System MUST send the order confirmation to the guest's email address within two minutes.
- **FR-004**: System MUST limit a guest order to 500 EUR; above that, the customer has to sign in.
- **FR-005**: System MUST block an email address after ten unpaid guest orders in one day.
- **FR-006**: System MUST delete a guest's name and address [NEEDS CLARIFICATION: retention period for guest data is not specified] after the order was delivered.
- **FR-007**: System MUST accept [NEEDS CLARIFICATION: payment methods for guests - card only, or invoice too?] from guests.
- **FR-008**: Users MUST be able to download the invoice of a guest order from the tracking page as a PDF.

### Key Entities *(include if feature involves data)*

- **Guest order**: An order with an email address and no customer. It keeps the address it was delivered to.
- **Tracking link**: A signed link that opens one order. It is valid for 90 days.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Visitors can complete a guest order in under three minutes.
- **SC-002**: The share of visitors who leave at the sign-up step falls below 15 percent.
- **SC-003**: Support tickets that ask where an order is fall by a third.

## Assumptions

- The existing payment provider is used, and no new one is added.
- Guests can order from a phone, and every page works at a width of 320 pixels.
- Gift cards are out of scope for the first version.
