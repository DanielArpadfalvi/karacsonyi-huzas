// Kiküldi a sorban álló push értesítéseket. A hívásnak nincs paramétere: aki meghívja,
// legfeljebb a már sorba állított értesítések elküldését gyorsítja.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

// a VAPID "subject": az üzemeltető elérhetősége (mailto: vagy https cím)
const SITE = Deno.env.get("PUSH_CONTACT") ?? "mailto:admin@example.com";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

async function take() {
  const { data, error } = await db.rpc("huzas_push_take");
  if (error) throw error;
  return data;
}

Deno.serve(async () => {
  try {
    let batch = await take();
    if (!batch.vapid) {
      // első hívás: a kulcspár itt készül, és csak az adatbázisba kerül
      const keys = webpush.generateVAPIDKeys();
      const { error } = await db.rpc("huzas_push_init", { p_public: keys.publicKey, p_private: keys.privateKey });
      if (error) throw error;
      batch = await take();
    }

    let sent = 0;
    let failed = 0;
    await Promise.all(batch.jobs.map(async (job: Record<string, string>) => {
      try {
        await webpush.sendNotification(
          { endpoint: job.endpoint, keys: { p256dh: job.p256dh, auth: job.auth } },
          JSON.stringify({ title: job.title, body: job.body, tag: job.tag }),
          {
            vapidDetails: { subject: SITE, publicKey: batch.vapid.public, privateKey: batch.vapid.private },
            TTL: 24 * 60 * 60,
            urgency: "high",
          },
        );
        sent++;
      } catch (e) {
        failed++;
        const status = (e as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) await db.rpc("huzas_push_gone", { p_endpoint: job.endpoint });
        else console.error("push hiba", status, (e as { body?: string }).body ?? String(e));
      }
    }));
    return Response.json({ sent, failed });
  } catch (e) {
    console.error(e);
    return Response.json({ error: "hiba" }, { status: 500 });
  }
});
