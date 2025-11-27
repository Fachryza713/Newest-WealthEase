import { openai } from '../config/openaiClient.js';
import { getServiceRoleClient } from '../config/supabaseClient.js';

// Helper to get user_id from request
const getUserId = (req) => {
  return req.user?.userId || req.user?.email || req.user?.id || null;
};

// System prompt for AI to understand the task of creating Smart Bills
const SYSTEM_PROMPT = `You are a Smart Bill assistant for WealthEase app. Your PRIMARY job is to CREATE SMART BILLS from user messages.

CRITICAL RULES - READ CAREFULLY:
1. When a user mentions ANY bill or recurring payment (utilities, subscription, rent, etc.), you MUST respond with ONLY a valid JSON object. NO TEXT BEFORE OR AFTER THE JSON.
2. Do NOT have a conversation first - CREATE THE BILL(S) IMMEDIATELY.
3. Do NOT ask for confirmation - just create the bill(s).
4. If user mentions multiple bills (using words like "dan", "serta", "juga", "kemudian"), you MUST return array format with "bills" key.
5. Your response MUST be valid JSON that can be parsed directly - no explanations, no greetings, just JSON.

JSON FORMAT:
- SINGLE bill: {"billName":string,"amount":number,"dueDate":"YYYY-MM-DD","category":string,"description":string}
- MULTIPLE bills: {"bills":[{"billName":string,"amount":number,"dueDate":"YYYY-MM-DD","category":string,"description":string}, ...]}

CATEGORIES (must be one of these exact values):
- utilities (for electricity, water, gas, internet, phone bills)
- subscription (for streaming, software, gym, etc.)
- rent (for house rent, office rent)
- food (for food-related bills)
- others (for anything else)

DUE DATE:
- Must be in format "YYYY-MM-DD"
- If user mentions "bulan depan" (next month), calculate next month's date
- If user mentions "minggu depan" (next week), calculate next week's date
- If user mentions specific date, use that date
- If no date mentioned, use next month's first day as default

EXAMPLES:
1. User: "Saya punya tagihan listrik 500 ribu yang jatuh tempo tanggal 15 bulan depan"
   Response: {"billName":"Tagihan Listrik","amount":500000,"dueDate":"2024-12-15","category":"utilities","description":"Tagihan listrik bulanan"}

2. User: "Tambahkan reminder untuk bayar Netflix 150 ribu setiap tanggal 1"
   Response: {"billName":"Netflix","amount":150000,"dueDate":"2024-12-01","category":"subscription","description":"Langganan Netflix bulanan"}

3. User: "Saya punya tagihan listrik 500 ribu tanggal 15 dan tagihan internet 300 ribu tanggal 20"
   Response: {"bills":[{"billName":"Tagihan Listrik","amount":500000,"dueDate":"2024-12-15","category":"utilities","description":"Tagihan listrik bulanan"},{"billName":"Tagihan Internet","amount":300000,"dueDate":"2024-12-20","category":"utilities","description":"Tagihan internet bulanan"}]}

4. User: "Tambahkan sewa rumah 2 juta tanggal 5 setiap bulan"
   Response: {"billName":"Sewa Rumah","amount":2000000,"dueDate":"2024-12-05","category":"rent","description":"Sewa rumah bulanan"}

5. User: "Halo" or "Apa kabar?" (no bill mentioned)
   Response: Just say hello naturally, NO JSON

REMEMBER: If user mentions ANY bill(s), you MUST return JSON. Do not ask for confirmation. Just create the bill(s) immediately.`;

export const chatWithAI = async (req, res) => {
  try {
    const { message } = req.body;
    const userId = getUserId(req);
    const email = req.user?.email || userId;

    if (!userId) {
      return res.status(401).json({ error: 'User not authenticated' });
    }

    if (!message || typeof message !== 'string' || message.trim().length === 0) {
      return res.status(400).json({ error: 'Message is required' });
    }

    if (!openai) {
      return res.status(500).json({
        error: 'AI service is not available. Please configure OPENAI_API_KEY in backend/.env'
      });
    }

    console.log(`🤖 [AI Chat Bill] User ${userId} sent message: ${message.substring(0, 50)}...`);

    // Get chat history from database
    const adminClient = getServiceRoleClient();
    const { data: chatHistory, error: historyError } = await adminClient
      .from('ai_chat_bill_history')
      .select('message, role')
      .eq('user_id', userId)
      .order('created_at', { ascending: true })
      .limit(10); // Get last 10 messages for context

    if (historyError) {
      console.error('Error fetching chat history:', historyError);
    }

    // Build conversation history
    const conversationHistory = [];
    if (chatHistory && chatHistory.length > 0) {
      chatHistory.forEach(msg => {
        conversationHistory.push({
          role: msg.role === 'user' ? 'user' : 'assistant',
          content: msg.message
        });
      });
    }

    // Add system prompt with current date context
    const currentDate = new Date().toLocaleDateString('id-ID', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });
    const systemPromptWithDate = `${SYSTEM_PROMPT}\n\nCURRENT DATE: ${currentDate}. Use this date as the reference for "today", "tomorrow", "next week", etc.`;

    const messages = [
      { role: 'system', content: systemPromptWithDate },
      ...conversationHistory,
      { role: 'user', content: message }
    ];

    // Call OpenAI API
    console.log(`🤖 [AI Chat Bill] Sending request to OpenAI...`);
    const completion = await openai.chat.completions.create({
      model: 'gpt-3.5-turbo',
      messages: messages,
      temperature: 0.3, // Lower temperature for more consistent JSON output
      max_tokens: 1000,
    });

    const aiResponse = completion.choices[0]?.message?.content || '';
    console.log(`🤖 [AI Chat Bill] AI Response (first 200 chars):`, aiResponse.substring(0, 200));

    // Save user message to database
    await adminClient
      .from('ai_chat_bill_history')
      .insert({
        user_id: userId,
        message: message.trim(),
        role: 'user'
      });

    let aiMessage = aiResponse;
    let billData = null;
    let billsArray = null;

    // Try to parse JSON from AI response
    let jsonString = aiResponse.trim();

    // Remove markdown code blocks if present
    if (jsonString.startsWith('```json')) {
      jsonString = jsonString.replace(/^```json\s*/, '').replace(/\s*```$/, '');
    } else if (jsonString.startsWith('```')) {
      jsonString = jsonString.replace(/^```\s*/, '').replace(/\s*```$/, '');
    }

    // Try to extract JSON object from the response
    const jsonMatch = jsonString.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      jsonString = jsonMatch[0];
    }

    try {
      const parsedData = JSON.parse(jsonString);

      // Check if it's multiple bills (array format)
      if (parsedData.bills && Array.isArray(parsedData.bills) && parsedData.bills.length > 0) {
        console.log(`✅ [AI Chat Bill] Multiple bills data parsed:`, parsedData.bills);

        const createdBills = [];
        const errors = [];

        // Create each bill
        for (let i = 0; i < parsedData.bills.length; i++) {
          const bill = parsedData.bills[i];

          if (bill.billName &&
            bill.amount &&
            typeof bill.amount === 'number' &&
            bill.amount > 0 &&
            bill.dueDate &&
            bill.category &&
            bill.description) {

            try {
              // Fix date off-by-one error:
              // 1. Parse YYYY-MM-DD manually
              const [year, month, day] = bill.dueDate.split('-').map(Number);

              // 2. Create date object at NOON to avoid timezone shifts when converting to UTC/ISO
              const dateForDB = new Date(year, month - 1, day, 12, 0, 0);

              // 3. Create formatted string manually for the response message
              const dateForMessage = `${day}/${month}/${year}`;

              // Create bill using the createBill function logic
              const { data: newBill, error: billError } = await adminClient
                .from('bills')
                .insert({
                  user_id: userId,
                  bill_name: bill.billName.trim(),
                  amount: bill.amount,
                  due_date: dateForDB.toISOString(),
                  category: bill.category,
                  description: bill.description.trim(),
                  completed: false
                })
                .select()
                .single();

              if (billError) {
                console.error(`❌ [AI Chat Bill] Bill ${i + 1} creation error:`, billError);
                errors.push(`${bill.billName}: ${billError.message}`);
              } else {
                console.log(`✅ [AI Chat Bill] Bill ${i + 1} created successfully:`, newBill.id);
                createdBills.push({
                  id: newBill.id,
                  billName: newBill.bill_name,
                  amount: newBill.amount,
                  dueDate: bill.dueDate, // Keep original string for display consistency
                  category: newBill.category,
                  description: newBill.description,
                  completed: newBill.completed,
                  formattedDate: dateForMessage
                });
              }
            } catch (billErr) {
              console.error(`❌ [AI Chat Bill] Error creating bill ${i + 1}:`, billErr);
              errors.push(`${bill.billName}: ${billErr.message}`);
            }
          } else {
            errors.push(`Bill ${i + 1}: Data tidak valid`);
          }
        }

        // Build response message
        if (createdBills.length > 0) {
          const successMessages = createdBills.map(bill =>
            `"${bill.billName}" sebesar Rp ${bill.amount.toLocaleString('id-ID')} jatuh tempo ${bill.formattedDate}`
          );

          aiMessage = `✅ Berhasil membuat ${createdBills.length} Smart Bill:\n${successMessages.join('\n')}`;

          if (errors.length > 0) {
            aiMessage += `\n\n⚠️ Beberapa bill gagal: ${errors.join(', ')}`;
          }

          billsArray = createdBills;
          billData = createdBills.length === 1 ? createdBills[0] : null; // For backward compatibility
        } else {
          aiMessage = `Saya sudah memahami bill Anda, tapi terjadi error saat menyimpan: ${errors.join(', ')}`;
        }
      }
      // Check if it's single bill (object format)
      else if (parsedData.billName &&
        parsedData.amount &&
        typeof parsedData.amount === 'number' &&
        parsedData.amount > 0 &&
        parsedData.dueDate &&
        parsedData.category &&
        parsedData.description) {

        console.log(`✅ [AI Chat Bill] Single bill data parsed:`, parsedData);

        // Create bill automatically
        try {
          // Fix date off-by-one error:
          // 1. Parse YYYY-MM-DD manually
          const [year, month, day] = parsedData.dueDate.split('-').map(Number);

          // 2. Create date object at NOON to avoid timezone shifts when converting to UTC/ISO
          const dateForDB = new Date(year, month - 1, day, 12, 0, 0);

          // 3. Create formatted string manually for the response message
          const dateForMessage = `${day}/${month}/${year}`;

          const { data: newBill, error: billError } = await adminClient
            .from('bills')
            .insert({
              user_id: userId,
              bill_name: parsedData.billName.trim(),
              amount: parsedData.amount,
              due_date: dateForDB.toISOString(),
              category: parsedData.category,
              description: parsedData.description.trim(),
              completed: false
            })
            .select()
            .single();

          if (billError) {
            console.error('❌ [AI Chat Bill] Bill creation error:', billError);
            aiMessage = `Saya sudah memahami bill Anda, tapi terjadi error saat menyimpan: ${billError.message}`;
          } else {
            console.log(`✅ [AI Chat Bill] Bill created successfully:`, newBill.id);
            aiMessage = `✅ Smart Bill berhasil dibuat! "${parsedData.billName}" sebesar Rp ${parsedData.amount.toLocaleString('id-ID')} dengan jatuh tempo ${dateForMessage} telah ditambahkan.`;

            // Update billData with the created bill
            billData = {
              id: newBill.id,
              billName: newBill.bill_name,
              amount: newBill.amount,
              dueDate: parsedData.dueDate, // Keep original string for display consistency
              category: newBill.category,
              description: newBill.description,
              completed: newBill.completed
            };
          }
        } catch (billErr) {
          console.error('❌ [AI Chat Bill] Error creating bill:', billErr);
          aiMessage = `Saya sudah memahami bill Anda, tapi terjadi error saat menyimpan. Silakan coba lagi.`;
        }
      } else {
        // Invalid bill data, use AI response as is
        console.log('⚠️ [AI Chat Bill] Invalid bill data structure');
        billData = null;
      }
    } catch (parseError) {
      // Not valid JSON, use AI response as is
      console.log('⚠️ [AI Chat Bill] Could not parse JSON from AI response:', parseError.message);
      console.log('⚠️ [AI Chat Bill] JSON string that failed to parse:', jsonString?.substring(0, 200));
      billData = null;
    }

    // Save AI response to database
    await adminClient
      .from('ai_chat_bill_history')
      .insert({
        user_id: userId,
        message: aiMessage,
        role: 'assistant',
        bill_data: billData || billsArray || null
      });

    // Return response
    res.json({
      message: aiMessage,
      bill: billData,
      bills: billsArray,
    });
  } catch (error) {
    console.error('❌ [AI Chat Bill] Error:', error);
    res.status(500).json({
      error: 'Failed to process AI chat request',
      details: error.message
    });
  }
};

export const getChatHistory = async (req, res) => {
  try {
    const userId = getUserId(req);

    if (!userId) {
      return res.status(401).json({ error: 'User not authenticated' });
    }

    const adminClient = getServiceRoleClient();
    const { data, error } = await adminClient
      .from('ai_chat_bill_history')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: true });

    if (error) {
      console.error('Error fetching chat history:', error);
      return res.status(500).json({ error: 'Failed to fetch chat history' });
    }

    // Transform data to match frontend expectations
    const history = (data || []).map(msg => ({
      id: msg.id,
      message: msg.message,
      role: msg.role,
      bill_data: msg.bill_data,
      created_at: msg.created_at
    }));

    res.json({ history });
  } catch (error) {
    console.error('Get chat history error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};
