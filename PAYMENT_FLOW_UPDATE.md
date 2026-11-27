# Direct booking and sandbox payment update

## What changed
- Added a **Book Appointment** tab inside the authenticated Patient Portal. Patients can book directly without using the AI Receptionist.
- The fee is loaded from the public clinic settings endpoint (`/api/clinic/settings`), using a service-specific fee when configured and otherwise the clinic default fee (₹500 in the current settings).
- The direct booking flow checks availability, creates a temporary slot hold, initiates a payment transaction through the existing backend payment service, runs the existing sandbox checkout endpoint, and only then creates the appointment with `payment_transaction_id` and `require_payment: true`.
- A successful sandbox transaction is linked to the booking reference by the backend. The UI displays the booking reference and sandbox payment status.
- Failed sandbox payments do not confirm an appointment and show a retry action.

## How to demonstrate
1. Start the backend and frontend using `npm.cmd run dev` from this project folder. If port 3001 is already occupied, do not start a second backend; make sure the existing backend is the one serving this project's API.
2. Sign in to the Patient Portal.
3. Open **Book Appointment**.
4. Choose a service, doctor (or any available doctor), and date; click **Find available slots**.
5. Select a slot and click **Proceed to Payment**.
6. The app runs the built-in sandbox simulator. No real money is charged. On success, the booking reference and payment status are shown.
7. To demonstrate failure handling, use **Simulate failed payment (for testing)**. It must not create a confirmed appointment; use **Retry payment** to try again.

## Important payment limitation
This uses the project's existing backend sandbox simulator (`/api/payments/initiate` and `/api/payments/sandbox-checkout`). It is a simulated sandbox payment flow, not proof that a live Razorpay checkout account or live payment capture is configured. Live Razorpay credentials and gateway checkout have not been verified as part of this update.

## Supabase persistence
When the backend is running in Supabase mode, payment transactions are inserted/updated through the existing `PaymentService` Supabase repository path and then linked to the confirmed booking reference. Keep the original backend `.env` credentials; do not commit or share `.env`.
