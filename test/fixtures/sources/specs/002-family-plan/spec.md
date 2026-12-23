# Feature Specification: Family plan

**Feature Branch**: `002-family-plan`

**Created**: 2026-05-18

**Status**: Draft

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Subscribe a household (Priority: P1)

A customer with a weekly bread box moves to a family plan and invites up to five people who live at the same address. Each member picks their own bread, and one parcel holds it all.

**Independent Test**: Can be tested by subscribing, inviting two members and closing the week.

**Acceptance Scenarios**:

1. **Given** a customer with an active box, **When** they choose the family plan, **Then** the change takes effect with the next weekly delivery.
2. **Given** an invited person without an account, **When** they accept, **Then** they create one with their own email address and password.
3. **Given** a member who picked nothing by Tuesday 18:00, **When** the week closes, **Then** they get the house loaf.

### User Story 2 - Pause and cancel (Priority: P2)

The owner of the plan pauses it during holidays, for one to eight weeks. A pause that is set after Tuesday 18:00 starts a week later. The owner can cancel at any time, and the plan then ends after the last week that was paid.

### User Story 3 - Leave the household (Priority: P3)

A member who moves out leaves the plan on their own. The owner can remove a member too. The person who leaves keeps the account and the order history.

### Edge Cases

- What happens when the weekly payment fails? The shop tries the card again after one day and after three days. If both fail, the plan pauses and every member gets an email.
- What happens when the owner deletes the account? Another adult member can take over the plan within 14 days. If nobody does, it ends.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST let the owner invite up to five members by email.
- **FR-002**: System MUST charge the owner once a week, on Wednesday morning, for the whole household.
- **FR-003**: System MUST price the plan at [NEEDS CLARIFICATION: weekly price of the family plan is not set].
- **FR-004**: System MUST deliver everything to one address, in one parcel.
- **FR-005**: System MUST show each member only their own picks, and show the owner all of them.
- **FR-006**: System MUST remind members who picked nothing on Monday at 10:00, by email and push notification.
- **FR-007**: Members under 16 MUST be added by the owner, without an email address of their own.
- **FR-008**: System MUST keep the price of a running plan for twelve months after a price change.

### Key Entities *(include if feature involves data)*

- **Plan**: Belongs to one owner, has a start week and a status: active, paused or ended.
- **Membership**: Links a person to a plan. A person is a member of one plan at most.
- **Pick**: What one member wants in one week.

## Success Criteria *(mandatory)*

- **SC-001**: 10 percent of subscribers move to the family plan within six months.
- **SC-002**: Fewer than 3 percent of family plans end in the first month.

## Open Questions

- Can a family plan be given as a gift?
- Do members see each other's dietary notes, such as allergies?
- [x] Does the plan work outside the delivery area? No.
- ~~Do we offer a student plan?~~
