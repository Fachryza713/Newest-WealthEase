import { openai } from '../config/openaiClient.js';
import { getServiceRoleClient } from '../config/supabaseClient.js';
import { addTransaction } from './transactionController.js';

// Helper to get user_id from request
const getUserId = (req) => {
  return req.user?.userId || req.user?.email || req.user?.id || null;
};

// Helper to detect if message is about a bill
const isBillRequest = (message) => {
  const lowerMessage = message.toLowerCase();

  // CRITICAL: Check for past tense indicators first - these indicate completed transactions, NOT bills
  const pastTenseKeywords = [
    'baru saja', 'sudah', 'tadi', 'kemarin', 'lalu', 'telah',
    'selesai', 'selesai bayar', 'sudah bayar', 'telah bayar',
    'baru bayar', 'tadi bayar', 'kemarin bayar', 'lalu bayar',
    'gajian', 'dapat gaji', 'terima gaji', 'menerima gaji'
  ];

  // If message contains past tense indicators, it's NOT a bill (it's a completed transaction)
  if (pastTenseKeywords.some(keyword => lowerMessage.includes(keyword))) {
    return false;
  }

  // Bill-specific keywords that indicate future obligations
  const billKeywords = [
    'tagihan', 'bill', 'jatuh tempo', 'due date', 'reminder',
    'bayar tagihan', 'pembayaran tagihan', 'utang tagihan',
    'listrik', 'air', 'internet', 'telepon', 'gas',
    'netflix', 'spotify', 'disney', 'subscription', 'langganan',
    'sewa', 'rent', 'kontrakan'
  ];

  // Future tense keywords that indicate bills (future obligations)
  const futureKeywords = [
    'akan', 'besok', 'lusa', 'nanti', 'minggu depan',
    'bulan depan', 'tahun depan', 'jatuh tempo', 'tanggal', 'rencana',
    'harus bayar', 'perlu bayar', 'wajib bayar'
  ];

  // Payment keywords (but only if combined with future tense)
  const paymentKeywords = [
    'bayar', 'membayar', 'bayarkan', 'pembayaran', 'melunasi', 'melunaskan',
    'setor', 'menyetor', 'cicil', 'mencicil', 'angsuran', 'biaya'
  ];

  // Direct bill keywords (utilities, subscriptions, etc.) - these are usually bills
  if (billKeywords.some(keyword => lowerMessage.includes(keyword))) {
    // But check if it's past tense - if so, it's a transaction, not a bill
    const hasPastTense = pastTenseKeywords.some(keyword => lowerMessage.includes(keyword));
    if (!hasPastTense) {
      return true;
    }
  }

  // Combination: future indicator + payment indicator = bill
  const hasFutureIndicator = futureKeywords.some(keyword => lowerMessage.includes(keyword));
  const hasPaymentIndicator = paymentKeywords.some(keyword => lowerMessage.includes(keyword));

  // Only return true if BOTH future and payment indicators exist, AND no past tense
  return hasFutureIndicator && hasPaymentIndicator;
};

// Helper to calculate due date for bills with natural language support
const calculateDueDate = (dateString = '', contextText = '') => {
  const today = new Date();
  const normalizedText = `${dateString} ${contextText}`.toLowerCase();
  const setDaysFromToday = (days) => {
    const result = new Date(today);
    result.setDate(result.getDate() + days);
    return result;
  };

  const monthMap = {
    januari: 0, februari: 1, maret: 2, april: 3, mei: 4,
    juni: 5, juli: 6, agustus: 7, september: 8, oktober: 9, november: 10, desember: 11,
    jan: 0, feb: 1, mar: 2, apr: 3, jun: 5, jul: 6, aug: 7, agu: 7, ags: 7, sep: 8, okt: 9, nov: 10, des: 11
  };

  const fallbackDate = new Date(today.getFullYear(), today.getMonth() + 1, today.getDate());

  const keywordHandlers = [
    { keywords: ['hari ini'], handler: () => today },
    { keywords: ['besok', 'esok'], handler: () => setDaysFromToday(1) },
    { keywords: ['lusa'], handler: () => setDaysFromToday(2) },
    { keywords: ['minggu depan'], handler: () => setDaysFromToday(7) },
    { keywords: ['dua minggu', '2 minggu'], handler: () => setDaysFromToday(14) },
    { keywords: ['bulan depan'], handler: () => new Date(today.getFullYear(), today.getMonth() + 1, today.getDate()) },
    { keywords: ['bulan ini'], handler: () => new Date(today.getFullYear(), today.getMonth(), today.getDate()) },
    { keywords: ['tahun depan'], handler: () => new Date(today.getFullYear() + 1, today.getMonth(), today.getDate()) }
  ];

  for (const { keywords, handler } of keywordHandlers) {
    if (keywords.some(keyword => normalizedText.includes(keyword))) {
      return handler().toISOString().split('T')[0];
    }
  }

  // Match patterns like "15 Januari" or "15 jan"
  const monthMatch = normalizedText.match(/(\d{1,2})\s*(januari|februari|maret|april|mei|juni|juli|agustus|september|oktober|november|desember|jan|feb|mar|apr|mei|jun|jul|agu|ags|sep|okt|nov|des)/i);
  if (monthMatch) {
    const day = parseInt(monthMatch[1], 10);
    const monthName = monthMatch[2];
    const monthIndex = monthMap[monthName];
    if (!isNaN(day) && typeof monthIndex === 'number') {
      const year = today.getMonth() > monthIndex ? today.getFullYear() + 1 : today.getFullYear();
      const date = new Date(year, monthIndex, day);
      return date.toISOString().split('T')[0];
    }
  }

  // Match explicit "tanggal 15"
  const dayOnlyMatch = normalizedText.match(/tanggal\s+(\d{1,2})/);
  if (dayOnlyMatch) {
    const day = parseInt(dayOnlyMatch[1], 10);
    if (!isNaN(day)) {
      const monthOffset = today.getDate() > day ? 1 : 0;
      const date = new Date(today.getFullYear(), today.getMonth() + monthOffset, day);
      return date.toISOString().split('T')[0];
    }
  }

  // Attempt to parse standard date formats
  if (dateString) {
    const parsed = new Date(dateString);
    if (!isNaN(parsed.getTime())) {
      return parsed.toISOString().split('T')[0];
    }
  }

  return fallbackDate.toISOString().split('T')[0];
};

const determineDueDate = (rawDueDate, userMessage) => {
  const relativeKeywords = [
    'akan', 'besok', 'esok', 'lusa', 'minggu depan', 'bulan depan',
    'tahun depan', 'nanti', 'segera', 'jatuh tempo', 'tanggal'
  ];
  const normalizedInput = `${rawDueDate || ''}`.toLowerCase();
  const normalizedMessage = `${userMessage || ''}`.toLowerCase();
  const hasRelativeIndicator = relativeKeywords.some(
    keyword => normalizedInput.includes(keyword) || normalizedMessage.includes(keyword)
  );

  if (!hasRelativeIndicator && rawDueDate) {
    const parsed = new Date(rawDueDate);
    if (!isNaN(parsed.getTime())) {
      return parsed.toISOString().split('T')[0];
    }
  }

  return calculateDueDate(rawDueDate, userMessage);
};

// System prompt for AI to understand the task
const SYSTEM_PROMPT = `You are a financial transaction assistant for WealthEase app. Your PRIMARY job is to CREATE TRANSACTIONS from user messages.

CRITICAL RULES - READ CAREFULLY:
1. When a user mentions ANY financial transaction (income or expense) that HAS ALREADY OCCURRED, you MUST respond with ONLY a valid JSON object. NO TEXT BEFORE OR AFTER THE JSON.
2. Do NOT have a conversation first - CREATE THE TRANSACTION(S) IMMEDIATELY.
3. Do NOT ask for confirmation - just create the transaction(s).
4. If user mentions multiple transactions (using words like "dan", "serta", "juga", "kemudian"), you MUST return array format with "transactions" key.
5. Your response MUST be valid JSON that can be parsed directly - no explanations, no greetings, just JSON.

IMPORTANT: DISTINGUISH BETWEEN TRANSACTIONS AND BILLS:
- TRANSACTIONS (what you should create): Financial activities that HAVE ALREADY HAPPENED
  - Keywords: "baru saja", "sudah", "tadi", "kemarin", "lalu", "telah", "gajian", "dapat", "menerima", "beli", "bayar" (when past tense)
  - Examples: "saya baru saja gajian 10 juta" → income transaction
  - Examples: "saya sudah bayar pajak 2 juta" → expense transaction
  - Examples: "saya baru saja beli makan 50 ribu" → expense transaction

- BILLS (NOT your job - these are handled separately): Future obligations that haven't been paid yet
  - Keywords: "akan", "besok", "nanti", "jatuh tempo", "tagihan", "reminder"
  - Examples: "saya akan bayar listrik besok" → NOT a transaction, this is a bill
  - Examples: "tagihan listrik jatuh tempo tanggal 15" → NOT a transaction, this is a bill

If user mentions future payments or bills, DO NOT create a transaction. Only create transactions for things that have ALREADY happened.

JSON FORMAT:
- SINGLE transaction: {"type":"income"|"expense","amount":number,"description":string,"category":string,"name":string}
- MULTIPLE transactions: {"transactions":[{"type":"income"|"expense","amount":number,"description":string,"category":string,"name":string}, ...]}

CATEGORIES:
Income: Salary, Freelance, Investment, Gift, Other
Expense: Food, Transportation, Shopping, Bills, Entertainment, Health, Education, Other

DETECTION RULES FOR MULTIPLE TRANSACTIONS:
- Look for keywords: "dan", "serta", "juga", "kemudian", "lalu", "plus", "dan juga"
- Look for multiple amounts mentioned in one sentence
- Look for both income AND expense in same message
- If user says "membeli X dan dapat Y" → 2 transactions (expense + income)
- If user says "bayar A dan bayar B" → 2 transactions (both expenses)
- If user says "dapat A dan dapat B" → 2 transactions (both income)

EXAMPLES:
1. User: "Saya dapat gaji 5 juta hari ini"
   Response: {"type":"income","amount":5000000,"description":"Gaji bulanan","category":"Salary","name":"Gaji"}

2. User: "Beli makan siang 50 ribu"
   Response: {"type":"expense","amount":50000,"description":"Makan siang","category":"Food","name":"Makan Siang"}

3. User: "Saya baru saja gajian sebesar 10 juta dan bayar pajak 2 juta"
   Response: {"transactions":[{"type":"income","amount":10000000,"description":"Gaji bulanan","category":"Salary","name":"Gaji"},{"type":"expense","amount":2000000,"description":"Pembayaran pajak","category":"Bills","name":"Pajak"}]}
   NOTE: "baru saja" and "bayar" (past tense) indicate completed transactions, NOT bills.

4. User: "Saya sudah bayar listrik 500 ribu tadi"
   Response: {"type":"expense","amount":500000,"description":"Pembayaran listrik","category":"Bills","name":"Listrik"}
   NOTE: "sudah" and "tadi" indicate a completed transaction, NOT a bill.

5. User: "Saya akan bayar listrik 500 ribu besok" (FUTURE - this is a BILL, NOT a transaction)
   Response: Just say "Saya akan membuatkan Smart Bill untuk tagihan listrik Anda" (NO JSON - this should be handled by bill system)

4. User: "saya baru saja membeli makan seharga 5 juta dan dapat uang dari investasi sebesar 10 juta"
   Response: {"transactions":[{"type":"expense","amount":5000000,"description":"Pembelian makanan","category":"Food","name":"Makan"},{"type":"income","amount":10000000,"description":"Uang dari investasi","category":"Investment","name":"Investasi"}]}
   NOTE: "baru saja" indicates completed transactions. This has 2 transactions - one expense (makan) and one income (investasi). MUST return array format.

5. User: "membeli makan 5 juta dan dapat investasi 10 juta"
   Response: {"transactions":[{"type":"expense","amount":5000000,"description":"Pembelian makanan","category":"Food","name":"Makan"},{"type":"income","amount":10000000,"description":"Uang dari investasi","category":"Investment","name":"Investasi"}]}
   NOTE: These are completed actions (membeli = bought, dapat = received), so they are transactions.

6. User: "Dapat gaji 8 juta, bayar listrik 500 ribu, dan beli makan 100 ribu"
   Response: {"transactions":[{"type":"income","amount":8000000,"description":"Gaji bulanan","category":"Salary","name":"Gaji"},{"type":"expense","amount":500000,"description":"Pembayaran listrik","category":"Bills","name":"Listrik"},{"type":"expense","amount":100000,"description":"Pembelian makanan","category":"Food","name":"Makan"}]}
   NOTE: "Dapat", "bayar", "beli" are past tense/completed actions, so these are transactions.

7. User: "Halo" or "Apa kabar?" (no transaction mentioned)
   Response: Just say hello naturally, NO JSON

KEYWORDS TO DETECT MULTIPLE TRANSACTIONS:
- "dan" (and) → usually means multiple transactions
- "serta" (also) → usually means multiple transactions  
- "juga" (also) → usually means multiple transactions
- "kemudian" (then) → usually means multiple transactions
- "lalu" (then) → usually means multiple transactions
- Comma-separated amounts → usually means multiple transactions
- Both "membeli/beli" AND "dapat/menerima" in same sentence → 2 transactions (expense + income)

REMEMBER: If user mentions ANY transaction(s), you MUST return JSON. Do not ask for confirmation. Just create the transaction(s) immediately.`;

// System prompt for bill creation
const BILL_SYSTEM_PROMPT = `You are a Smart Bill assistant for WealthEase app. Your PRIMARY job is to CREATE SMART BILLS from user messages.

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

2. User: "Tambahkan tagihan listrik 500 ribu tanggal 15 bulan depan"
   Response: {"billName":"Tagihan Listrik","amount":500000,"dueDate":"2024-12-15","category":"utilities","description":"Tagihan listrik bulanan"}

3. User: "Tambahkan reminder untuk bayar Netflix 150 ribu setiap tanggal 1"
   Response: {"billName":"Netflix","amount":150000,"dueDate":"2024-12-01","category":"subscription","description":"Langganan Netflix bulanan"}

REMEMBER: If user mentions ANY bill(s), you MUST return JSON. Do not ask for confirmation. Just create the bill(s) immediately.`;

// Handle bill request
const handleBillRequest = async (req, res, message, userId) => {
  try {
    const adminClient = getServiceRoleClient();
    
    // Get chat history
    const { data: chatHistory } = await adminClient
      .from('ai_chat_history')
      .select('message, role')
      .eq('user_id', userId)
      .order('created_at', { ascending: true })
      .limit(10);

    // Build messages array for OpenAI
    const messages = [
      { role: 'system', content: BILL_SYSTEM_PROMPT }
    ];

    if (chatHistory && chatHistory.length > 0) {
      chatHistory.forEach(chat => {
        messages.push({
          role: chat.role === 'assistant' ? 'assistant' : 'user',
          content: chat.message
        });
      });
    }

    messages.push({ role: 'user', content: message });

    // Call OpenAI API
    const completion = await openai.chat.completions.create({
      model: 'gpt-3.5-turbo',
      messages: messages,
      temperature: 0.3,
      max_tokens: 1000,
      response_format: { type: "text" }
    });

    const aiResponse = completion.choices[0].message.content.trim();
    console.log(`🤖 [AI Chat Bill] AI response: ${aiResponse.substring(0, 200)}...`);

    // Save user message
    await adminClient
      .from('ai_chat_history')
      .insert({
        user_id: userId,
        message: message,
        role: 'user'
      });

    // Parse JSON from AI response
    let billData = null;
    let billsArray = null;
    let aiMessage = aiResponse;
    let jsonString = null;

    const jsonMatch = aiResponse.match(/```json\s*([\s\S]*?)\s*```/);
    if (jsonMatch && jsonMatch[1]) {
      jsonString = jsonMatch[1];
    } else {
      const directJsonMatch = aiResponse.match(/\{[\s\S]*\}/);
      if (directJsonMatch) {
        jsonString = directJsonMatch[0];
      }
    }

    const validCategories = ['utilities', 'subscription', 'rent', 'food', 'others'];

    if (jsonString) {
      try {
        const parsedData = JSON.parse(jsonString);
        
        // Check for multiple bills
        if (parsedData.bills && Array.isArray(parsedData.bills)) {
          console.log(`✅ [AI Chat Bill] Multiple bills detected: ${parsedData.bills.length} bills`);
          
          const createdBills = [];
          const errors = [];
          
          for (let i = 0; i < parsedData.bills.length; i++) {
            const bill = parsedData.bills[i];
            const resolvedDueDate = determineDueDate(bill.dueDate, message);
            
            if (bill.billName && 
                bill.amount && 
                typeof bill.amount === 'number' && 
                bill.amount > 0 &&
                bill.dueDate &&
                validCategories.includes(bill.category) &&
                bill.description) {
              
              try {
                const { data: newBill, error: billError } = await adminClient
                  .from('bills')
                  .insert({
                    user_id: userId,
                    bill_name: bill.billName.trim(),
                    amount: bill.amount,
                    due_date: resolvedDueDate,
                    category: bill.category,
                    description: bill.description.trim(),
                    completed: false
                  })
                  .select()
                  .single();

                if (billError) {
                  console.error(`❌ [AI Chat Bill] Bill ${i+1} creation error:`, billError);
                  errors.push(`${bill.billName}: ${billError.message}`);
                } else {
                  console.log(`✅ [AI Chat Bill] Bill ${i+1} created successfully:`, newBill.id);
                  createdBills.push({
                    id: newBill.id,
                    billName: newBill.bill_name,
                    amount: newBill.amount,
                    dueDate: newBill.due_date,
                    category: newBill.category,
                    description: newBill.description,
                    completed: newBill.completed
                  });
                }
              } catch (billErr) {
                console.error(`❌ [AI Chat Bill] Error creating bill ${i+1}:`, billErr);
                errors.push(`${bill.billName}: ${billErr.message}`);
              }
            } else {
              errors.push(`Bill ${i+1}: Data tidak valid`);
            }
          }
          
          if (createdBills.length > 0) {
            const successMessages = createdBills.map(bill => 
              `"${bill.billName}" sebesar Rp ${bill.amount.toLocaleString('id-ID')} jatuh tempo ${new Date(bill.dueDate).toLocaleDateString('id-ID')}`
            );
            
            aiMessage = `✅ Berhasil membuat ${createdBills.length} Smart Bill:\n${successMessages.join('\n')}`;
            
            if (errors.length > 0) {
              aiMessage += `\n\n⚠️ Beberapa bill gagal: ${errors.join(', ')}`;
            }
            
            billsArray = createdBills;
          } else {
            aiMessage = `Saya sudah memahami bill Anda, tapi terjadi error saat menyimpan: ${errors.join(', ')}`;
          }
        }
        // Check for single bill
        else if (parsedData.billName && 
            parsedData.amount && 
            typeof parsedData.amount === 'number' && 
            parsedData.amount > 0 &&
            parsedData.dueDate &&
            validCategories.includes(parsedData.category) &&
            parsedData.description) {
          
          console.log(`✅ [AI Chat Bill] Single bill data parsed:`, parsedData);
          const resolvedDueDate = determineDueDate(parsedData.dueDate, message);

          try {
            const { data: newBill, error: billError } = await adminClient
              .from('bills')
              .insert({
                user_id: userId,
                bill_name: parsedData.billName.trim(),
                amount: parsedData.amount,
                due_date: resolvedDueDate,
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
              aiMessage = `✅ Smart Bill berhasil dibuat! "${parsedData.billName}" sebesar Rp ${parsedData.amount.toLocaleString('id-ID')} jatuh tempo ${new Date(newBill.due_date).toLocaleDateString('id-ID')} telah ditambahkan.`;
              
              billData = {
                id: newBill.id,
                billName: newBill.bill_name,
                amount: newBill.amount,
                dueDate: newBill.due_date,
                category: newBill.category,
                description: newBill.description,
                completed: newBill.completed
              };
            }
          } catch (billErr) {
            console.error('❌ [AI Chat Bill] Error creating bill:', billErr);
            aiMessage = `Saya sudah memahami bill Anda, tapi terjadi error saat menyimpan. Silakan coba lagi.`;
          }
        }
      } catch (parseError) {
        console.log('⚠️ [AI Chat Bill] Could not parse JSON:', parseError.message);
        billData = null;
        billsArray = null;
      }
    }

    // Save AI response
    await adminClient
      .from('ai_chat_history')
      .insert({
        user_id: userId,
        message: aiMessage,
        role: 'assistant',
        transaction_data: billsArray || billData // Store bill data in transaction_data field for compatibility
      });

    // Return response (using bill format)
    res.json({
      message: aiMessage,
      bill: billData,
      bills: billsArray,
      transaction: null, // No transaction
      transactions: null
    });

  } catch (error) {
    console.error('❌ [AI Chat Bill] Error:', error);
    res.status(500).json({ 
      error: 'Failed to process bill request',
      details: error.message 
    });
  }
};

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

    console.log(`🤖 [AI Chat] User ${userId} sent message: ${message.substring(0, 50)}...`);

    // Check if this is a bill request
    const isBill = isBillRequest(message);
    console.log(`🔍 [AI Chat] Is bill request: ${isBill}`);

    // If it's a bill request, handle it as a bill
    if (isBill) {
      return await handleBillRequest(req, res, message, userId);
    }

    // Get chat history from database
    const adminClient = getServiceRoleClient();
    const { data: chatHistory, error: historyError } = await adminClient
      .from('ai_chat_history')
      .select('message, role')
      .eq('user_id', userId)
      .order('created_at', { ascending: true })
      .limit(10); // Get last 10 messages for context

    // Build messages array for OpenAI
    const messages = [
      { role: 'system', content: SYSTEM_PROMPT }
    ];

    // Add chat history
    if (chatHistory && chatHistory.length > 0) {
      chatHistory.forEach(chat => {
        messages.push({
          role: chat.role === 'assistant' ? 'assistant' : 'user',
          content: chat.message
        });
      });
    }

    // Add current user message
    messages.push({ role: 'user', content: message });

    // Call OpenAI API
    const completion = await openai.chat.completions.create({
      model: 'gpt-3.5-turbo',
      messages: messages,
      temperature: 0.3, // Lower temperature for more consistent JSON output
      max_tokens: 1000, // Increased for multiple transactions
      response_format: { type: "text" } // Keep as text to allow natural language when no transaction
    });

    const aiResponse = completion.choices[0].message.content.trim();
    console.log(`🤖 [AI Chat] AI full response:`, aiResponse);
    console.log(`🤖 [AI Chat] AI response preview: ${aiResponse.substring(0, 200)}...`);

    // Save user message to database
    await adminClient
      .from('ai_chat_history')
      .insert({
        user_id: userId,
        message: message,
        role: 'user'
      });

    // Try to parse JSON from AI response
    let transactionData = null;
    let transactionsArray = null;
    let aiMessage = aiResponse;

    // Try to extract JSON from response (AI might wrap it in text, markdown, etc.)
    // First, try to find JSON in markdown code blocks
    let jsonString = null;
    const codeBlockMatch = aiResponse.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/);
    if (codeBlockMatch) {
      jsonString = codeBlockMatch[1];
    } else {
      // Try to find JSON object directly
      const jsonMatch = aiResponse.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        jsonString = jsonMatch[0];
      }
    }

    if (jsonString) {
      try {
        const parsedData = JSON.parse(jsonString);
        
        // Check if it's multiple transactions (array format)
        if (parsedData.transactions && Array.isArray(parsedData.transactions)) {
          console.log(`✅ [AI Chat] Multiple transactions detected: ${parsedData.transactions.length} transactions`);
          
          const createdTransactions = [];
          const errors = [];
          
          // Process each transaction
          for (let i = 0; i < parsedData.transactions.length; i++) {
            const tx = parsedData.transactions[i];
            
            // Validate transaction data
            if (tx.type && 
                (tx.type === 'income' || tx.type === 'expense') &&
                tx.amount && 
                typeof tx.amount === 'number' &&
                tx.amount > 0 &&
                tx.category &&
                tx.name) {
              
              try {
                const { data: newTransaction, error: transactionError } = await adminClient
                  .from('transactions')
                  .insert({
                    user_id: userId,
                    type: tx.type,
                    amount: tx.amount,
                    name: tx.name,
                    category: tx.category,
                    description: tx.description || tx.name,
                    date: new Date().toISOString()
                  })
                  .select()
                  .single();

                if (transactionError) {
                  console.error(`❌ [AI Chat] Transaction ${i+1} creation error:`, transactionError);
                  errors.push(`${tx.name}: ${transactionError.message}`);
                } else {
                  console.log(`✅ [AI Chat] Transaction ${i+1} created successfully:`, newTransaction.id);
                  createdTransactions.push({
                    id: newTransaction.id,
                    type: tx.type,
                    amount: tx.amount,
                    name: tx.name,
                    category: tx.category,
                    description: tx.description || tx.name
                  });
                }
              } catch (transactionErr) {
                console.error(`❌ [AI Chat] Error creating transaction ${i+1}:`, transactionErr);
                errors.push(`${tx.name}: ${transactionErr.message}`);
              }
            } else {
              errors.push(`Transaksi ${i+1}: Data tidak valid`);
            }
          }
          
          // Build response message
          if (createdTransactions.length > 0) {
            const successMessages = createdTransactions.map(tx => 
              `${tx.type === 'income' ? 'Pendapatan' : 'Pengeluaran'} "${tx.name}" sebesar Rp ${tx.amount.toLocaleString('id-ID')}`
            );
            
            aiMessage = `✅ Berhasil membuat ${createdTransactions.length} transaksi:\n${successMessages.join('\n')}`;
            
            if (errors.length > 0) {
              aiMessage += `\n\n⚠️ Beberapa transaksi gagal: ${errors.join(', ')}`;
            }
            
            transactionsArray = createdTransactions;
            transactionData = createdTransactions.length === 1 ? createdTransactions[0] : null; // For backward compatibility
          } else {
            aiMessage = `Saya sudah memahami transaksi Anda, tapi terjadi error saat menyimpan: ${errors.join(', ')}`;
          }
        }
        // Check if it's single transaction (object format)
        else if (parsedData.type && 
            (parsedData.type === 'income' || parsedData.type === 'expense') &&
            parsedData.amount && 
            typeof parsedData.amount === 'number' &&
            parsedData.amount > 0 &&
            parsedData.category &&
            parsedData.name) {
          
          console.log(`✅ [AI Chat] Single transaction data parsed:`, parsedData);

          // Create transaction automatically
          try {
            const { data: newTransaction, error: transactionError } = await adminClient
              .from('transactions')
              .insert({
                user_id: userId,
                type: parsedData.type,
                amount: parsedData.amount,
                name: parsedData.name,
                category: parsedData.category,
                description: parsedData.description || parsedData.name,
                date: new Date().toISOString()
              })
              .select()
              .single();

            if (transactionError) {
              console.error('❌ [AI Chat] Transaction creation error:', transactionError);
              aiMessage = `Saya sudah memahami transaksi Anda, tapi terjadi error saat menyimpan: ${transactionError.message}`;
            } else {
              console.log(`✅ [AI Chat] Transaction created successfully:`, newTransaction.id);
              aiMessage = `✅ Transaksi berhasil dibuat! ${parsedData.type === 'income' ? 'Pendapatan' : 'Pengeluaran'} sebesar Rp ${parsedData.amount.toLocaleString('id-ID')} untuk "${parsedData.name}" telah ditambahkan.`;
              
              // Update transactionData with the created transaction
              transactionData = {
                id: newTransaction.id,
                type: parsedData.type,
                amount: parsedData.amount,
                name: parsedData.name,
                category: parsedData.category,
                description: parsedData.description || parsedData.name
              };
            }
          } catch (transactionErr) {
            console.error('❌ [AI Chat] Error creating transaction:', transactionErr);
            aiMessage = `Saya sudah memahami transaksi Anda, tapi terjadi error saat menyimpan. Silakan coba lagi.`;
          }
        } else {
          // Invalid transaction data, use AI response as is
          console.log('⚠️ [AI Chat] Invalid transaction data structure');
          transactionData = null;
        }
      } catch (parseError) {
        // Not valid JSON, use AI response as is
        console.log('⚠️ [AI Chat] Could not parse JSON from AI response:', parseError.message);
        console.log('⚠️ [AI Chat] JSON string that failed to parse:', jsonString?.substring(0, 200));
        transactionData = null;
      }
    } else {
      // No JSON found in response
      console.log('⚠️ [AI Chat] No JSON found in AI response. AI might be having a conversation instead of creating transaction.');
      console.log('⚠️ [AI Chat] User message was:', message);
      console.log('⚠️ [AI Chat] AI response was:', aiResponse.substring(0, 200));
      
      // Check if user message contains transaction keywords but AI didn't return JSON
      const transactionKeywords = [
        'dapat', 'menerima', 'gaji', 'income', 'pendapatan',
        'beli', 'membeli', 'bayar', 'pembayaran', 'expense', 'pengeluaran',
        'juta', 'ribu', 'rupiah', 'rupiah'
      ];
      const hasTransactionKeywords = transactionKeywords.some(keyword => 
        message.toLowerCase().includes(keyword)
      );
      
      if (hasTransactionKeywords) {
        console.log('⚠️ [AI Chat] WARNING: User message contains transaction keywords but AI did not return JSON!');
        console.log('⚠️ [AI Chat] This might indicate the AI prompt needs adjustment or the model is not following instructions.');
        // We could add a fallback here, but for now just log the issue
      }
    }

    // Save AI response to database
    // Store transaction data (single or array) in transaction_data field
    const transactionDataToStore = transactionsArray || transactionData;
    
    await adminClient
      .from('ai_chat_history')
      .insert({
        user_id: userId,
        message: aiMessage,
        role: 'assistant',
        transaction_data: transactionDataToStore
      });

    // Return response
    res.json({
      message: aiMessage,
      transaction: transactionData ? {
        id: transactionData.id || transactionData.transactionId,
        type: transactionData.type,
        amount: transactionData.amount,
        name: transactionData.name,
        category: transactionData.category,
        description: transactionData.description
      } : null,
      transactions: transactionsArray || (transactionData ? [transactionData] : null) // Always return array format for frontend
    });

  } catch (error) {
    console.error('❌ [AI Chat] Error:', error);
    res.status(500).json({ 
      error: 'Failed to process AI chat request',
      details: error.message 
    });
  }
};

// Get chat history
export const getChatHistory = async (req, res) => {
  try {
    const userId = getUserId(req);

    if (!userId) {
      return res.status(401).json({ error: 'User not authenticated' });
    }

    const adminClient = getServiceRoleClient();
    const { data: chatHistory, error } = await adminClient
      .from('ai_chat_history')
      .select('id, message, role, transaction_data, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: true });

    if (error) {
      console.error('❌ [AI Chat] Error fetching history:', error);
      return res.status(500).json({ error: 'Failed to fetch chat history' });
    }

    res.json({ history: chatHistory || [] });
  } catch (error) {
    console.error('❌ [AI Chat] Error:', error);
    res.status(500).json({ error: 'Failed to get chat history' });
  }
};

