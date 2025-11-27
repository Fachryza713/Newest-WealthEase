import { openai } from '../config/openaiClient.js';
import { getServiceRoleClient } from '../config/supabaseClient.js';

// Helper to get user_id from request
const getUserId = (req) => {
  return req.user?.userId || req.user?.email || req.user?.id || null;
};

// Helper to calculate date range based on period
const getDateRange = (period) => {
  const today = new Date();
  const startDate = new Date(today);
  startDate.setMonth(startDate.getMonth() - 3); // Get last 3 months of data
  
  if (period === 'weekly') {
    const endDate = new Date(today);
    endDate.setDate(endDate.getDate() + 7); // Next 7 days
    return { startDate, endDate, forecastDays: 7 };
  } else {
    const endDate = new Date(today);
    endDate.setMonth(endDate.getMonth() + 1); // Next month
    return { startDate, endDate, forecastDays: 30 };
  }
};

export const generateForecast = async (req, res) => {
  try {
    const { period = 'monthly' } = req.body;
    const userId = getUserId(req);

    if (!userId) {
      return res.status(401).json({ error: 'User not authenticated' });
    }

    if (!['weekly', 'monthly'].includes(period)) {
      return res.status(400).json({ error: 'period must be "weekly" or "monthly"' });
    }

    if (!openai) {
      return res.status(500).json({ 
        error: 'AI service is not available. Please configure OPENAI_API_KEY in backend/.env' 
      });
    }

    console.log(`🔮 [AI Forecast] Generating forecast for user ${userId}, period: ${period}`);

    const adminClient = getServiceRoleClient();
    const { startDate, endDate, forecastDays } = getDateRange(period);

    // Get user's financial data
    // 1. Get transactions summary (last 3 months)
    const { data: transactions, error: transactionsError } = await adminClient
      .from('transactions')
      .select('type, amount, date, category, name')
      .eq('user_id', userId)
      .gte('date', startDate.toISOString())
      .order('date', { ascending: false });

    if (transactionsError) {
      console.error('❌ [AI Forecast] Error fetching transactions:', transactionsError);
      return res.status(500).json({ error: 'Failed to fetch transactions data' });
    }

    // 2. Get current balance
    const { data: balanceData, error: balanceError } = await adminClient
      .from('balance')
      .select('balance')
      .eq('user_id', userId)
      .single();

    if (balanceError && balanceError.code !== 'PGRST116') {
      console.error('❌ [AI Forecast] Error fetching balance:', balanceError);
    }

    const currentBalance = balanceData?.balance || 0;

    // 3. Get upcoming bills
    const { data: bills, error: billsError } = await adminClient
      .from('bills')
      .select('bill_name, amount, due_date, category, completed')
      .eq('user_id', userId)
      .eq('completed', false)
      .gte('due_date', new Date().toISOString())
      .order('due_date', { ascending: true })
      .limit(10);

    if (billsError) {
      console.error('❌ [AI Forecast] Error fetching bills:', billsError);
    }

    // Calculate statistics from transactions
    const totalIncome = transactions
      ?.filter(tx => tx.type === 'income')
      .reduce((sum, tx) => sum + Number(tx.amount || 0), 0) || 0;

    const totalExpense = transactions
      ?.filter(tx => tx.type === 'expense')
      .reduce((sum, tx) => sum + Number(tx.amount || 0), 0) || 0;

    const avgMonthlyIncome = totalIncome / 3; // Last 3 months average
    const avgMonthlyExpense = totalExpense / 3;

    // Calculate upcoming bills total
    const upcomingBillsTotal = bills
      ?.filter(bill => !bill.completed)
      .reduce((sum, bill) => sum + Number(bill.amount || 0), 0) || 0;

    // Build prompt for OpenAI
    const prompt = `You are a financial forecasting AI assistant for WealthEase app. Analyze the following financial data and provide predictions. ALL RESPONSES MUST BE IN BAHASA INDONESIA.

USER FINANCIAL DATA:
- Current Balance: Rp ${currentBalance.toLocaleString('id-ID')}
- Average Monthly Income (last 3 months): Rp ${avgMonthlyIncome.toLocaleString('id-ID')}
- Average Monthly Expense (last 3 months): Rp ${avgMonthlyExpense.toLocaleString('id-ID')}
- Upcoming Bills Total: Rp ${upcomingBillsTotal.toLocaleString('id-ID')}
- Number of Upcoming Bills: ${bills?.length || 0}
- Forecast Period: ${period === 'weekly' ? '7 days' : '30 days'}

RECENT TRANSACTIONS SUMMARY:
${transactions?.slice(0, 10).map(tx => 
  `- ${tx.type === 'income' ? 'Income' : 'Expense'}: ${tx.name} (${tx.category}) - Rp ${Number(tx.amount).toLocaleString('id-ID')} on ${new Date(tx.date).toLocaleDateString('id-ID')}`
).join('\n') || 'No recent transactions'}

UPCOMING BILLS:
${bills?.map(bill => 
  `- ${bill.bill_name} (${bill.category}): Rp ${Number(bill.amount).toLocaleString('id-ID')} due ${new Date(bill.due_date).toLocaleDateString('id-ID')}`
).join('\n') || 'No upcoming bills'}

TASK:
1. Predict the balance for the next ${forecastDays} days (${period === 'weekly' ? '7 days' : '30 days'}) based on:
   - Current balance
   - Average income pattern
   - Average expense pattern
   - Upcoming bills
   - Historical spending trends

2. Provide financial advice/insights (3-5 items) in BAHASA INDONESIA such as:
   - Peringatan pengeluaran jika pengeluaran melebihi pemasukan
   - Rekomendasi menabung
   - Saran investasi jika saldo positif
   - Pengingat pembayaran tagihan
   - Tips optimasi anggaran

3. Estimate prediction accuracy (0-100%) based on data quality and historical consistency

IMPORTANT: ALL ADVICE MUST BE IN BAHASA INDONESIA. Do not use English.

RESPONSE FORMAT (MUST BE VALID JSON, NO TEXT BEFORE OR AFTER):
{
  "forecastBalance": [number, number, ...], // Array of predicted balance for each day (${forecastDays} values)
  "advice": ["saran 1 dalam bahasa Indonesia", "saran 2 dalam bahasa Indonesia", ...], // Array of 3-5 financial advice strings IN BAHASA INDONESIA
  "accuracy": number // 0-100, prediction accuracy percentage
}

IMPORTANT:
- forecastBalance array must have exactly ${forecastDays} numbers
- Each number represents predicted balance at end of that day
- Consider bills due dates when calculating daily balance
- Be realistic - if expenses > income, balance should decrease
- If balance is negative, show warning in advice
- Accuracy should reflect data quality (more data = higher accuracy)`;

    console.log(`🤖 [AI Forecast] Sending request to OpenAI...`);

    // Call OpenAI API
    const completion = await openai.chat.completions.create({
      model: 'gpt-3.5-turbo',
      messages: [
        {
          role: 'system',
          content: 'You are a financial forecasting expert for WealthEase app. Always respond with valid JSON only, no additional text. ALL ADVICE MUST BE IN BAHASA INDONESIA.'
        },
        {
          role: 'user',
          content: prompt
        }
      ],
      temperature: 0.3, // Lower temperature for more consistent output
      max_tokens: 2000,
      response_format: { type: "text" } // Keep as text to parse JSON
    });

    const aiResponse = completion.choices[0].message.content.trim();
    console.log(`🤖 [AI Forecast] AI response preview: ${aiResponse.substring(0, 200)}...`);

    // Parse JSON from AI response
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

    if (!jsonString) {
      console.error('❌ [AI Forecast] No JSON found in AI response');
      return res.status(500).json({ 
        error: 'AI did not return valid JSON format',
        details: 'Please try again or contact support'
      });
    }

    try {
      const forecastData = JSON.parse(jsonString);

      // Validate response structure
      if (!forecastData.forecastBalance || !Array.isArray(forecastData.forecastBalance)) {
        throw new Error('Missing or invalid forecastBalance array');
      }

      if (!forecastData.advice || !Array.isArray(forecastData.advice)) {
        throw new Error('Missing or invalid advice array');
      }

      if (typeof forecastData.accuracy !== 'number' || forecastData.accuracy < 0 || forecastData.accuracy > 100) {
        throw new Error('Missing or invalid accuracy (must be 0-100)');
      }

      // Ensure forecastBalance has correct length
      if (forecastData.forecastBalance.length !== forecastDays) {
        console.warn(`⚠️ [AI Forecast] forecastBalance length mismatch. Expected ${forecastDays}, got ${forecastData.forecastBalance.length}`);
        // Pad or trim array to match expected length
        if (forecastData.forecastBalance.length < forecastDays) {
          const lastValue = forecastData.forecastBalance[forecastData.forecastBalance.length - 1] || currentBalance;
          while (forecastData.forecastBalance.length < forecastDays) {
            forecastData.forecastBalance.push(lastValue);
          }
        } else {
          forecastData.forecastBalance = forecastData.forecastBalance.slice(0, forecastDays);
        }
      }

      console.log(`✅ [AI Forecast] Forecast generated successfully`);
      console.log(`   - Balance predictions: ${forecastData.forecastBalance.length} days`);
      console.log(`   - Advice items: ${forecastData.advice.length}`);
      console.log(`   - Accuracy: ${forecastData.accuracy}%`);

      // Return forecast data
      res.json({
        success: true,
        forecast: {
          forecastBalance: forecastData.forecastBalance,
          advice: forecastData.advice,
          accuracy: forecastData.accuracy
        },
        metadata: {
          period,
          currentBalance,
          avgMonthlyIncome,
          avgMonthlyExpense,
          upcomingBillsTotal,
          forecastDays
        }
      });

    } catch (parseError) {
      console.error('❌ [AI Forecast] Error parsing AI response:', parseError);
      console.error('   JSON string:', jsonString.substring(0, 500));
      return res.status(500).json({ 
        error: 'Failed to parse AI response',
        details: parseError.message
      });
    }

  } catch (error) {
    console.error('❌ [AI Forecast] Error:', error);
    res.status(500).json({ 
      error: 'Failed to generate forecast',
      details: error.message 
    });
  }
};

