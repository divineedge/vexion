/** Field notes for bots. Lists the fields the owner sees and the fields create/edit accept. */

export type AreaNotes = {
  area: string;
  view: string[];
  create: string[];
  edit: string[];
  notes: string;
};

const NOTES: AreaNotes[] = [
  {
    area: "customers",
    view: [
      "id", "name", "email", "phone", "secondaryPhone", "company", "accountKind", "contacts", "customerType", "referralSource", "referringCustomerId",
      "billingAddress", "billingCity", "billingState", "billingZip", "billingPropertyId",
      "physicalAddress", "physicalCity", "physicalState", "physicalZip",
      "notes", "tags", "customFieldValues",
      "smsOptOut", "emailOptOut", "receiveTexts", "receiveEmails",
      "preferredInvoiceDelivery", "preferredEstimateDelivery", "preferredContactMethod",
      "autoInvoiceOnCompletion", "requirePrepayment", "paymentTermsDays", "paymentTerms", "noCardAlertSilenced", "cardRequirementBypassed", "cardOnFile",
      "prepaid", "servicePlanStatus", "servicePlanName", "servicePlanStart", "servicePlanEnd",
      "engagement", "recordKind", "acquiredFromCampaignId", "acquiredByEmployeeId", "doorHangerVisitId",
      "quoteLinkId", "quoteLinkChannel", "quoteLinkName", "archivedAt", "hiddenAt",
      "googleReviewLeft", "googleReviewLeftAt", "facebookReviewLeft", "facebookReviewLeftAt", "lastReviewRequestSentAt", "lastReviewRequestChannel",
      "createdAt", "updatedAt",
    ],
    create: ["name", "email", "phone", "secondaryPhone", "company", "notes", "billingAddress", "billingCity", "billingState", "billingZip", "physicalAddress", "physicalCity", "physicalState", "physicalZip", "customerType", "referralSource", "tags"],
    edit: [
      "name", "email", "phone", "secondaryPhone", "company", "customerType", "referralSource", "referringCustomerId",
      "billingAddress", "billingCity", "billingState", "billingZip", "billingPropertyId",
      "physicalAddress", "physicalCity", "physicalState", "physicalZip",
      "notes", "tags", "customFieldValues",
      "smsOptOut", "emailOptOut", "receiveTexts", "receiveEmails",
      "preferredInvoiceDelivery", "preferredEstimateDelivery", "preferredContactMethod",
      "autoInvoiceOnCompletion", "requirePrepayment", "paymentTermsDays", "noCardAlertSilenced",
      "engagement", "accountKind", "contacts", "staffNote",
      "acquiredFromCampaignId", "acquiredByEmployeeId", "doorHangerVisitId",
      "googleReviewLeft", "googleReviewLeftAt", "facebookReviewLeft", "facebookReviewLeftAt", "lastReviewRequestSentAt", "lastReviewRequestChannel",
      "action",
    ],
    notes: "List 50 at a time with page and limit. filter can be all, active, past, archived, or leads. all, active, and past are customers. leads is the lead list. includeArchived true also returns archived customers. smsOptOut and emailOptOut show who must not get marketing. receiveTexts false or receiveEmails false also blocks that channel. Send action delete with the customer recordId to draft an archive. Approval archives the customer and keeps history. Call and dispatch notes on the customer and their properties are included when Call and dispatch notes Read is on.",
  },
  {
    area: "customerReviews",
    view: ["id", "googleReviewLeft", "googleReviewLeftAt", "facebookReviewLeft", "facebookReviewLeftAt", "lastReviewRequestSentAt", "lastReviewRequestChannel"],
    create: [],
    edit: ["googleReviewLeft", "googleReviewLeftAt", "facebookReviewLeft", "facebookReviewLeftAt", "lastReviewRequestSentAt", "lastReviewRequestChannel"],
    notes: "recordId is the customer id. Google or Facebook is which review-left flag you set. lastReviewRequestChannel is email, sms, or both. This path updates the customer's Google review left and Facebook review left fields. It does not create a Reviews-page rating row.",
  },
  {
    area: "leads",
    view: ["id", "name", "email", "phone", "secondaryPhone", "company", "notes", "tags", "smsOptOut", "emailOptOut", "receiveTexts", "receiveEmails", "engagement", "recordKind", "googleReviewLeft", "facebookReviewLeft"],
    create: ["name", "email", "phone", "secondaryPhone", "company", "notes", "billingAddress", "physicalAddress", "customerType", "referralSource", "tags"],
    edit: ["name", "email", "phone", "secondaryPhone", "company", "notes", "tags", "smsOptOut", "emailOptOut", "receiveTexts", "receiveEmails", "engagement"],
    notes: "Leads use the same customer fields. Opt-out fields are visible. The customers list with filter leads also returns leads.",
  },
  {
    area: "reviews",
    view: ["id", "customerId", "jobId", "invoiceId", "estimateId", "channel", "sentAt", "rating", "checklistSelections", "feedbackText", "improvementText", "publicRedirected", "respondedAt", "reviewStatus", "reviewedBy", "reviewNote", "createdAt", "updatedAt", "googleReviewLeft", "googleReviewLeftAt", "facebookReviewLeft", "facebookReviewLeftAt", "lastReviewRequestSentAt", "lastReviewRequestChannel"],
    create: ["name"],
    edit: ["name"],
    notes: "A Reviews-page row is a review request with a rating and feedback. Creating one currently needs name, stays a draft, and approval does not send the request. Google and Facebook left live on the customer. Record those with customerReviews.",
  },
  {
    area: "templates",
    view: ["id", "name", "channel", "subject", "body", "category", "templateKind", "createdAt", "updatedAt"],
    create: ["name", "channel", "subject", "body", "category", "templateKind"],
    edit: [],
    notes: "Broadcast and communication templates are edited on Templates in the Growth sidebar. Staff can edit, duplicate, and test a saved template there. channel is email or sms. Email needs subject. category makes a communication template: quick_reply, appointment_reminder, delay_notice, pre_service, or follow_up. Create stays a draft until an employee approves it. The bot can create a template. Staff edit a saved template in the office app.",
  },
  {
    area: "broadcast",
    view: ["id", "name", "channel", "subject", "body", "status", "purpose", "audience", "photos", "recipientCount", "recipientFilter", "stats", "scheduledFor", "providerState", "openedCount", "clickedCount", "repliedCount", "unsubscribedCount", "recipients", "createdAt", "sentAt", "createdBy"],
    create: ["action", "channel", "subject", "body", "audience", "name", "photos"],
    edit: [],
    notes: "audience can be all, active, past, leads, customers and leads, or interested. photos is a list of { photoBase64, caption }. Create stays a pending draft and is not sent. After approval it is still an unsent broadcast draft until the owner sends it. Email includes the photos. SMS stays text. Open one broadcast to read opens, clicks, replies, and unsubscribes. Marketing skips anyone with smsOptOut, emailOptOut, receiveTexts false, or receiveEmails false.",
  },
  {
    area: "campaigns",
    view: ["id", "name", "channel", "budget", "startDate", "endDate", "notes", "customerCount", "broadcasts"],
    create: ["name", "channel", "budget", "startDate", "endDate", "notes"],
    edit: ["name"],
    notes: "Google and Facebook ads are tracked in Ads, not as campaigns. A text or email campaign uses the broadcast fields.",
  },
  {
    area: "jobs",
    view: [
      "id", "title", "description", "status", "priority", "customerId", "customer", "customerName", "propertyId",
      "assigneeId", "employee", "employeeName", "crewId", "crew", "crewName",
      "scheduledAt", "completedAt", "estimatedDuration", "actualMinutes", "billableMinutes", "clockInAt",
      "lineItems", "jobParts", "suppliesNeeded", "tags", "completionPhotos",
      "serviceId", "serviceIds", "planId", "invoiceId", "invoiced", "billingKind",
      "recurrenceRule", "recurrenceParentId", "source", "createdAt", "updatedAt",
    ],
    create: ["title", "scheduledAt", "customerId", "description", "totalAmount"],
    edit: ["title"],
    notes: "status can be scheduled, waitlist, in_progress, completed, on_hold, or cancelled. startDate and endDate filter the scheduled day. completedStartDate and completedEndDate filter the completion day. Each row includes the customer, the employee or crew, and completion photos. Open a photo with GET /jobs/:jobId/photos/:photoId, and add ?source=form for a form photo.",
  },
  {
    area: "visits",
    view: ["id", "purpose", "status", "customerId", "propertyId", "assigneeId", "scheduledAt", "completedAt", "completionPhotos"],
    create: ["purpose", "scheduledAt", "customerId", "propertyId"],
    edit: ["purpose"],
    notes: "status can be upcoming or completed. startDate and endDate include both days.",
  },
  {
    area: "properties",
    view: ["id", "customerId", "address", "nickname", "notes", "tags", "lat", "lng", "geofenceLat", "geofenceLng", "geofenceRadius", "measurementPolygons", "mapPins", "measurements"],
    create: ["customerId", "address", "nickname", "notes"],
    edit: ["address", "nickname", "notes", "tags", "lat", "lng", "action"],
    notes: "List can page and search by customer or address. includeArchived true also returns archived properties. View returns every map pin the owner sees: location, geofence, and measurement dots. Move the location pin with change.lat and change.lng. Send action delete with the property recordId to draft an archive. Approval sets isArchived true and keeps measurements and history. Draft write waits for approval. Call and dispatch notes on the property are included when Call and dispatch notes Read is on.",
  },
  {
    area: "callDispatchNotes",
    view: ["id", "kind", "body", "authorId", "authorName", "createdAt", "customerId", "customerName", "propertyId", "propertyAddress", "targetType", "tenantId"],
    create: ["kind", "body", "customerId", "propertyId"],
    edit: ["kind", "body", "customerId", "propertyId"],
    notes: "View without recordId returns every call and dispatch note. change.customerId or change.propertyId filters that list and still returns every matching note. Open one note with recordId. kind is call or dispatch. A note is on the customer when propertyId is empty, and on the property when propertyId is set. Write adds a new note and keeps every earlier note. Draft write waits for approval.",
  },
  {
    area: "billing",
    view: ["id", "invoiceNumber", "customerId", "customer", "status", "issueDate", "lineItems", "amountPaid", "balance"],
    create: ["customerId", "total", "description", "lineItems"],
    edit: [],
    notes: "Dollar amounts stay off unless Include dollar amounts is on. Sending invoices and charging cards stay with office staff.",
  },
  {
    area: "estimates",
    view: ["id", "customerId", "status", "lineItems", "notes"],
    create: ["customerId", "total", "description", "lineItems"],
    edit: [],
    notes: "Create stays a draft until an employee approves it.",
  },
  {
    area: "inventory",
    view: ["id", "name", "sku", "description", "typeName", "sizeName", "photoUrl", "quantity", "vendor"],
    create: ["name", "sku", "description", "photoBase64"],
    edit: ["name", "sku", "description", "photoBase64", "removePhoto", "action"],
    notes: "Cost and sell price stay off unless Include dollar amounts is on. Edit an existing item with recordId, or with the item id on the viewed record. Send action delete with the item recordId to draft a delete. Usage unit can be wt oz, fl oz, lb, gal, L, ft, each, or count. Attach a photo with photoBase64 or photoUrl.",
  },
  {
    area: "interested",
    view: ["id", "name", "phone", "email", "notes", "receiveTexts", "receiveEmails"],
    create: ["name", "phone", "email", "notes"],
    edit: ["name"],
    notes: "Interested people can be a broadcast audience.",
  },
];

export function aiEmployeeApiNotes() {
  return {
    work: "POST /work with area, mode view or edit, optional recordId, and change.",
    drafts: "Draft write stays pending until an employee approves it. Broadcast and template creates stay pending even on Write, and a broadcast is not sent.",
    areas: NOTES,
  };
}
