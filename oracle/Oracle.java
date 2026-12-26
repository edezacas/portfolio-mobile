import com.google.gson.GsonBuilder;
import java.io.File;
import java.io.PrintStream;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.EnumSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.function.BiConsumer;
import java.util.stream.Collectors;
import name.abuchen.portfolio.model.*;
import name.abuchen.portfolio.money.CurrencyConverter;
import name.abuchen.portfolio.money.CurrencyConverterImpl;
import name.abuchen.portfolio.money.CurrencyUnit;
import name.abuchen.portfolio.money.ExchangeRate;
import name.abuchen.portfolio.money.ExchangeRateProvider;
import name.abuchen.portfolio.money.ExchangeRateProviderFactory;
import name.abuchen.portfolio.money.ExchangeRateTimeSeries;
import name.abuchen.portfolio.money.Money;
import name.abuchen.portfolio.money.impl.ExchangeRateTimeSeriesImpl;
import name.abuchen.portfolio.money.impl.FixedExchangeRateProvider;
import name.abuchen.portfolio.money.impl.SecurityBasedExchangeRateProvider;
import name.abuchen.portfolio.snapshot.ClientSnapshot;
import name.abuchen.portfolio.snapshot.PerformanceIndex;
import name.abuchen.portfolio.snapshot.PortfolioSnapshot;
import name.abuchen.portfolio.snapshot.SecurityPosition;
import name.abuchen.portfolio.snapshot.security.LazySecurityPerformanceRecord;
import name.abuchen.portfolio.snapshot.security.LazySecurityPerformanceSnapshot;
import name.abuchen.portfolio.util.Interval;
import org.eclipse.core.runtime.NullProgressMonitor;

/** Writes and reads .portfolio files with the real Portfolio Performance core. */
public class Oracle
{
    private static final String PASSWORD = "contraseña-ñ1";

    public static void main(String[] args) throws Exception
    {
        if (args.length == 1 && args[0].equals("fixtures"))
            fixtures(new File("test/fixtures"));
        else if (args.length == 3 && args[0].equals("dump"))
            new PrintStream(System.out, true, StandardCharsets.UTF_8).println(dump(new File(args[1]), args[2]));
        else
            throw new IllegalArgumentException("usage: fixtures | dump <file> <password>");
    }

    private static void fixtures(File directory) throws Exception
    {
        Client client = basicClient();
        save(client, new File(directory, "basic-aes128.portfolio"), SaveFlag.BINARY, SaveFlag.AES128);
        save(client, new File(directory, "basic-aes256.portfolio"), SaveFlag.BINARY, SaveFlag.AES256);
        save(client, new File(directory, "xml-encrypted.portfolio"), SaveFlag.XML, SaveFlag.AES256);
        savePlain(client, new File(directory, "basic-plain.portfolio"), SaveFlag.BINARY);
        savePlain(client, new File(directory, "xml-plain.portfolio"), SaveFlag.XML);
        write(directory, "basic.json", dump(new File(directory, "basic-aes128.portfolio"), PASSWORD));

        Map<String, List<Object>> rates = new LinkedHashMap<>();
        Map<String, ExchangeRateTimeSeries> series = new LinkedHashMap<>();
        rates(rates, series, "USD", 10300, 37, 1400);
        rates(rates, series, "GBP", 8300, 23, 500);
        write(directory, "multi-rates.json", json(rates));

        File multi = new File(directory, "multi.portfolio");
        save(multiClient(), multi, SaveFlag.BINARY, SaveFlag.AES256);
        Client loaded = ClientFactory.load(multi, PASSWORD.toCharArray(), new NullProgressMonitor());
        write(directory, "multi.json",
                        json(expected(loaded, converter(loaded, series, loaded.getBaseCurrency()))));

        fxFixtures(directory);
        pathFixtures(directory);
    }

    /** Which of two paths of the same weight the desktop takes. */
    private static void pathFixtures(File directory) throws Exception
    {
        LocalDate day = date(6, 16);
        Map<String, Object> result = new LinkedHashMap<>();
        // the set, and so the order, in which the desktop looks for the next currency to visit
        result.put("order", new ArrayList<>(CurrencyUnit.getAvailableCurrencyUnits().stream()
                        .map(CurrencyUnit::getCurrencyCode).collect(Collectors.toSet())));
        result.put("day", day.toEpochDay());

        List<Object> cases = new ArrayList<>();
        tie(cases, day, "the example of the review", "TWD EUR", "HKD 9.1650, USD 1.1780",
                        "HKD TWD 4.03, USD TWD 31.50");
        tie(cases, day, "the example of the review, inverted", "EUR TWD", "HKD 9.1650, USD 1.1780",
                        "HKD TWD 4.03, USD TWD 31.50");
        tie(cases, day, "a currency quoted against two", "TWD EUR", "CHF 0.9300, SEK 11.2000",
                        "CHF TWD 35.70, SEK TWD 3.05");
        tie(cases, day, "a currency quoted against three", "TWD EUR", "CAD 1.6000, DKK 7.4600, NOK 11.7000",
                        "CAD TWD 23.10, DKK TWD 4.90, NOK TWD 3.00");
        tie(cases, day, "currencies of the same bucket", "TWD EUR", "CNY 8.2700, THB 36.9000",
                        "CNY TWD 4.41, THB TWD 0.98");
        tie(cases, day, "KWD/JPY with KWD/USD", "KWD EUR", "JPY 183.50, USD 1.1780",
                        "KWD JPY 480.00, KWD USD 3.25");
        tie(cases, day, "at the second step", "VND EUR", "CHF 0.9300, SEK 11.2000",
                        "VND TWD 0.0012, TWD CHF 0.0280, TWD SEK 0.3270");
        tie(cases, day, "securities and the ECB", "EUR TWD", "HKD 9.1650",
                        "EUR CHF 0.93, CHF USD 1.27, HKD TWD 4.03, USD TWD 31.50");
        result.put("cases", cases);
        write(directory, "paths.json", json(result));
    }

    /**
     * The rate of a pair "FROM TO" with the securities as written and reversed.
     *
     * @param ecb "CUR rate, ..."
     * @param securities "CUR TARGET price, ..."
     */
    private static void tie(List<Object> cases, LocalDate day, String name, String pair, String ecb,
                    String securities) throws Exception
    {
        Map<String, ExchangeRateTimeSeries> series = new LinkedHashMap<>();
        Map<String, String> ecbRates = new LinkedHashMap<>();
        for (String entry : ecb.split(", "))
        {
            String[] parts = entry.split(" ");
            ExchangeRateTimeSeriesImpl rates = new ExchangeRateTimeSeriesImpl(new FixedExchangeRateProvider(), "EUR",
                            parts[0]);
            rates.addRate(new ExchangeRate(day, new BigDecimal(parts[1])));
            series.put(parts[0], rates);
            ecbRates.put(parts[0], parts[1]);
        }

        List<String[]> list = new ArrayList<>(Arrays.stream(securities.split(", ")).map(s -> s.split(" ")).toList());
        for (int order = 0; order < 2; order++, Collections.reverse(list))
        {
            Client client = new Client();
            for (String[] parts : list)
                exchangeRate(client, parts[0] + "/" + parts[1], parts[0], parts[1]).addPrice(
                                new SecurityPrice(day, new BigDecimal(parts[2]).movePointRight(8).longValueExact()));

            String[] parts = pair.split(" ");
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("name", name);
            result.put("ecb", ecbRates);
            result.put("securities", List.copyOf(list));
            result.put("from", parts[0]);
            result.put("to", parts[1]);
            result.put("rate", converter(client, series, parts[1]).getRate(day, parts[0]).getValue()
                            .stripTrailingZeros().toPlainString());
            cases.add(result);
        }
    }

    private static void fxFixtures(File directory) throws Exception
    {
        Map<String, List<Object>> rates = new LinkedHashMap<>();
        Map<String, ExchangeRateTimeSeries> series = new LinkedHashMap<>();
        rates(rates, series, "USD", 10300, 37, 1400);
        rates(rates, series, "GBP", 8300, 23, 500);
        rates(rates, series, "CHF", 9200, 29, 600);
        write(directory, "fx-rates.json", json(rates));

        File file = new File(directory, "fx.portfolio");
        save(fxClient(), file, SaveFlag.BINARY, SaveFlag.AES256);
        Client client = ClientFactory.load(file, PASSWORD.toCharArray(), new NullProgressMonitor());
        CurrencyConverter converter = converter(client, series, client.getBaseCurrency());

        List<Security> benchmarks = client.getSecurities().stream()
                        .filter(s -> List.of("Índice USD", "Índice TWD", "Franc AG").contains(s.getName())).toList();
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("holdings", List.of(holdings(client, converter, date(9, 20)),
                        holdings(client, converter, date(12, 24))));
        result.put("intervals", List.of(interval(client, converter, date(1, 1), date(12, 31), benchmarks),
                        interval(client, converter, date(1, 7), date(12, 24), benchmarks),
                        interval(client, converter, date(11, 24), date(12, 24), benchmarks)));

        List<Object> table = new ArrayList<>();
        for (String pair : List.of("USD EUR", "EUR USD", "TWD EUR", "EUR TWD", "AED EUR", "EUR AED", "GBX EUR",
                        "EUR GBX", "GBP EUR", "CHF EUR", "EUR CHF", "TWD AED", "GBX CHF", "AED GBX", "DEM USD",
                        "USD AED", "CHF USD", "TWD USD", "EUR GBP", "CHF TWD", "GBX GBP", "USD GBX"))
        {
            String[] parts = pair.split(" ");
            // before the first price, a weekend, ordinary days, around "latest" and after it
            for (LocalDate day : List.of(date(1, 2), date(3, 15), date(6, 16), date(9, 20), date(12, 19),
                            date(12, 23), date(12, 30)))
            {
                Map<String, Object> entry = new LinkedHashMap<>();
                entry.put("from", parts[0]);
                entry.put("to", parts[1]);
                entry.put("day", day.toEpochDay());
                entry.put("rate", converter.with(parts[1]).getRate(day, parts[0]).getValue().stripTrailingZeros()
                                .toPlainString());
                table.add(entry);
            }
        }
        result.put("rates", table);
        write(directory, "fx.json", json(result));
    }

    private static Client fxClient() throws Exception
    {
        Client client = new Client();
        client.setBaseCurrency("EUR");

        Security dollar = exchangeRate(client, "EUR/USD", "EUR", "USD");
        prices(dollar, date(1, 13), date(12, 12), 1_08000000L, 12345L);
        dollar.setLatest(new LatestSecurityPrice(date(12, 22), 1_25000000L));
        Security taiwan = exchangeRate(client, "USD/TWD", "USD", "TWD");
        prices(taiwan, date(2, 3), date(12, 31), 31_50000000L, 1234567L);
        // no prices: of a pair nothing uses, as the desktop would value its currencies 1 to 1 through it
        exchangeRate(client, "EUR/SEK", "EUR", "SEK");
        Security pound = exchangeRate(client, "EUR/GBP (antiguo)", "EUR", "GBP");
        prices(pound, date(1, 2), date(10, 31), 85000000L, 4321L);
        pound.setRetired(true);

        Security usa = security(client, "Dollar Inc", "USD");
        prices(usa, date(1, 2), date(12, 19), 100_00000000L, 710203L);
        Security formosa = security(client, "Formosa Ltd", "TWD");
        prices(formosa, date(1, 2), date(12, 31), 580_00000000L, 3_7654321L);
        Security dubai = security(client, "Dubai PJSC", "AED");
        prices(dubai, date(2, 3), date(12, 31), 12_34560000L, 111111L);
        Security london = security(client, "London plc", "GBX");
        prices(london, date(2, 3), date(12, 31), 1234_56780000L, 1_7654321L);
        Security franc = security(client, "Franc AG", "CHF");
        prices(franc, date(1, 2), date(12, 31), 90_00000000L, 1_234567L);
        Security unquoted = security(client, "Sin precio AG", "CHF");
        Security dollarIndex = security(client, "Índice USD", "USD");
        prices(dollarIndex, date(1, 2), date(12, 19), 4321_12345678L, 4_1234567L);
        Security taiwanIndex = security(client, "Índice TWD", "TWD");
        prices(taiwanIndex, date(1, 2), date(12, 19), 17000_00000000L, 9_1234567L);

        Account eur = account(client, "Cuenta EUR", "EUR");
        Account usd = account(client, "Cuenta USD", "USD");
        Account twd = account(client, "Cuenta TWD", "TWD");
        Account aed = account(client, "Cuenta AED", "AED");
        Account chf = account(client, "Cuenta CHF", "CHF");
        Portfolio broker = portfolio(client, "Broker", eur);
        Portfolio asia = portfolio(client, "Broker Asia", twd);

        cash(eur, date(1, 8), AccountTransaction.Type.DEPOSIT, 3000000);
        cash(usd, date(1, 9), AccountTransaction.Type.DEPOSIT, 500000);
        cash(twd, date(1, 10), AccountTransaction.Type.DEPOSIT, 20000000);
        cash(aed, date(1, 13), AccountTransaction.Type.DEPOSIT, 527500);
        cash(chf, date(1, 14), AccountTransaction.Type.DEPOSIT, 100000);
        trade(broker, usd, PortfolioTransaction.Type.BUY, date(2, 3), usa, 10_00000000L, 100500, 500, null);
        trade(asia, twd, PortfolioTransaction.Type.BUY, date(2, 10), formosa, 100_00000000L, 5800000, 2000, null)
                        .addUnit(new Transaction.Unit(Transaction.Unit.Type.TAX, Money.of("TWD", 90000)));
        trade(broker, aed, PortfolioTransaction.Type.BUY, date(2, 17), dubai, 150_50000000L, 186000, 700, null);
        trade(broker, eur, PortfolioTransaction.Type.BUY, date(3, 3), london, 100_12345678L, 146000, 700,
                        "GBX 0.0119");
        trade(broker, eur, PortfolioTransaction.Type.BUY, date(3, 4), franc, 25_00000000L, 240000, 300, "CHF 1.0600");
        delivery(broker, PortfolioTransaction.Type.DELIVERY_INBOUND, date(5, 5), unquoted, 3_00000000L, 31000);
        delivery(asia, PortfolioTransaction.Type.DELIVERY_INBOUND, date(5, 6), usa, 2_00000000L, 22000);
        transfer(eur, usd, date(6, 10), 100000, 108765);
        cash(eur, date(6, 14), AccountTransaction.Type.DEPOSIT, 500000);
        trade(broker, usd, PortfolioTransaction.Type.SELL, date(7, 1), usa, 4_00000000L, 43000, 300, null)
                        .addUnit(new Transaction.Unit(Transaction.Unit.Type.TAX, Money.of("USD", 2100)));
        delivery(asia, PortfolioTransaction.Type.DELIVERY_OUTBOUND, date(7, 15), formosa, 12_50000000L, 700000);
        // a sale that uses up more than one purchase, one of them from the other portfolio
        trade(broker, usd, PortfolioTransaction.Type.BUY, date(7, 21), usa, 3_33333333L, 34100, 250, null);
        move(asia, broker, date(7, 22), usa, 2_00000000L, "USD", 21000);
        trade(broker, eur, PortfolioTransaction.Type.SELL, date(7, 23), usa, 8_12345678L, 71000, 290, "USD 0.9300");
        // part of a purchase moves away and the rest is partly sold
        move(broker, asia, date(7, 24), london, 40_00000001L, "GBX", 4800000);
        trade(broker, eur, PortfolioTransaction.Type.SELL, date(7, 25), london, 33_33333333L, 47000, 0, "GBX 0.0117");
        // on the same day, what comes in counts before what goes out, whatever the order in the file
        delivery(broker, PortfolioTransaction.Type.DELIVERY_OUTBOUND, date(7, 28), franc, 27_00000000L, 250000);
        delivery(broker, PortfolioTransaction.Type.DELIVERY_INBOUND, date(7, 28), franc, 30_00000000L, 280000);
        cash(twd, date(8, 1), AccountTransaction.Type.INTEREST, 4321);
        cash(aed, date(8, 4), AccountTransaction.Type.REMOVAL, 25000);
        AccountTransaction dividend = cash(usd, date(8, 5), AccountTransaction.Type.DIVIDENDS, 1700);
        dividend.setSecurity(usa);
        dividend.addUnit(new Transaction.Unit(Transaction.Unit.Type.TAX, Money.of("USD", 300)));
        cash(usd, date(8, 6), AccountTransaction.Type.FEES, 1200).setSecurity(usa);
        cash(usd, date(8, 7), AccountTransaction.Type.FEES_REFUND, 450).setSecurity(usa);
        cash(usd, date(8, 8), AccountTransaction.Type.TAXES, 800).setSecurity(usa);
        cash(usd, date(8, 11), AccountTransaction.Type.TAX_REFUND, 350).setSecurity(usa);

        fixUuids(client);
        client.getSettings().getConfigurationSet("PerformanceChartView-PICKER")
                        .add(chart("Referencias", series("[b]Security" + dollarIndex.getUUID(), true),
                                        series("[b]Security" + taiwanIndex.getUUID(), true)));
        return client;
    }

    private static Security exchangeRate(Client client, String name, String currency, String target)
    {
        Security security = security(client, name, currency);
        security.setTargetCurrencyCode(target);
        return security;
    }

    private static void write(File directory, String name, String content) throws Exception
    {
        Files.writeString(Path.of(directory.getPath(), name), content + "\n");
    }

    private static String json(Object value)
    {
        return new GsonBuilder().setPrettyPrinting().create().toJson(value);
    }

    private static Client basicClient() throws Exception
    {
        Client client = new Client();
        client.setBaseCurrency("EUR");

        Security security = new Security("ACME", "EUR");
        security.addPrice(new SecurityPrice(LocalDate.of(2026, 1, 5), 100_00000000L));
        security.addPrice(new SecurityPrice(LocalDate.of(2026, 1, 6), 101_50000000L));
        client.addSecurity(security);

        Account account = new Account("Cash");
        account.setCurrencyCode("EUR");
        client.addAccount(account);

        Portfolio portfolio = new Portfolio("Broker");
        portfolio.setReferenceAccount(account);
        client.addPortfolio(portfolio);

        account.addTransaction(new AccountTransaction(LocalDateTime.of(2026, 1, 2, 0, 0), "EUR", 500000, null,
                        AccountTransaction.Type.DEPOSIT));

        BuySellEntry purchase = new BuySellEntry(portfolio, account);
        purchase.setType(PortfolioTransaction.Type.BUY);
        purchase.setDate(LocalDateTime.of(2026, 1, 5, 10, 30));
        purchase.setSecurity(security);
        purchase.setShares(10_00000000L);
        purchase.setCurrencyCode("EUR");
        purchase.setAmount(100500);
        purchase.getPortfolioTransaction()
                        .addUnit(new Transaction.Unit(Transaction.Unit.Type.FEE, Money.of("EUR", 500)));
        purchase.insert();

        fixUuids(client);
        return client;
    }

    /** Random UUIDs would make every run produce different fixtures. */
    private static void fixUuids(Client client) throws Exception
    {
        List<Object> objects = new ArrayList<>();
        objects.addAll(client.getSecurities());
        objects.addAll(client.getAccounts());
        objects.addAll(client.getPortfolios());
        client.getAccounts().forEach(a -> objects.addAll(a.getTransactions()));
        client.getPortfolios().forEach(p -> objects.addAll(p.getTransactions()));

        for (int index = 0; index < objects.size(); index++)
        {
            Class<?> type = objects.get(index).getClass();
            while (Arrays.stream(type.getDeclaredFields()).noneMatch(f -> f.getName().equals("uuid")))
                type = type.getSuperclass();
            var field = type.getDeclaredField("uuid");
            field.setAccessible(true);
            field.set(objects.get(index), String.format("00000000-0000-0000-0000-%012d", index + 1));
        }
    }

    private static Client multiClient() throws Exception
    {
        Client client = new Client();
        client.setBaseCurrency("EUR");

        Security alpha = security(client, "Alpha SE", "EUR");
        prices(alpha, date(1, 13), date(12, 19), 101_23456789L, 1_234567L);
        Security beta = security(client, "Beta Inc", "USD");
        prices(beta, date(1, 2), date(12, 12), 55_10203040L, 710203L);
        beta.setLatest(new LatestSecurityPrice(date(12, 23), 63_98765432L));
        Security gamma = security(client, "Gamma plc", "GBX");
        prices(gamma, date(2, 3), date(12, 31), 1234_56780000L, 1_7654321L);
        Security index = security(client, "Índice", null);
        prices(index, date(1, 2), date(12, 19), 4321_12345678L, 4_1234567L);
        Security late = security(client, "Delta NV", "EUR");
        prices(late, date(5, 2), date(12, 31), 20_00000001L, 333333L);
        Security unquoted = security(client, "Epsilon Corp", "USD");

        Account eur = account(client, "Cuenta EUR", "EUR");
        Account usd = account(client, "Cuenta USD", "USD");
        account(client, "Cuenta vacía", "EUR");

        Portfolio a = portfolio(client, "Broker A", eur);
        Portfolio b = portfolio(client, "Broker B", usd);
        portfolio(client, "Sin posiciones", eur);

        cash(eur, date(1, 8), AccountTransaction.Type.DEPOSIT, 2000000);
        cash(usd, date(1, 15), AccountTransaction.Type.DEPOSIT, 500000);
        trade(a, eur, PortfolioTransaction.Type.BUY, date(1, 15), alpha, 12_34567891L, 126000, 590, null);
        trade(b, usd, PortfolioTransaction.Type.BUY, date(2, 3), beta, 40_50000000L, 230000, 250, null);
        trade(a, eur, PortfolioTransaction.Type.BUY, date(2, 10), beta, 15_25000000L, 80500, 500, "USD 0.9100");
        trade(a, eur, PortfolioTransaction.Type.BUY, date(2, 17), gamma, 100_12345678L, 146000, 700, "GBX 0.0119");
        trade(a, eur, PortfolioTransaction.Type.BUY, date(3, 3), late, 33_33333333L, 70000, 0, null);
        transfer(eur, usd, date(3, 10), 100000, 108765);

        move(a, b, date(4, 7), beta, 5_00000000L, "USD", 29000);

        delivery(b, PortfolioTransaction.Type.DELIVERY_INBOUND, date(5, 5), alpha, 3_00000000L, 31000);
        // Saturday: no price and no rate on the day itself
        cash(eur, date(6, 14), AccountTransaction.Type.DEPOSIT, 500000);
        trade(a, eur, PortfolioTransaction.Type.SELL, date(7, 1), alpha, 4_00000000L, 43000, 300, null);
        delivery(b, PortfolioTransaction.Type.DELIVERY_OUTBOUND, date(7, 15), beta, 2_50000000L, 15000);

        AccountTransaction dividend = cash(usd, date(8, 1), AccountTransaction.Type.DIVIDENDS, 4321);
        dividend.setSecurity(beta);
        dividend.addUnit(new Transaction.Unit(Transaction.Unit.Type.TAX, Money.of("USD", 765)));
        cash(eur, date(8, 4), AccountTransaction.Type.INTEREST, 1234);
        cash(eur, date(8, 5), AccountTransaction.Type.INTEREST_CHARGE, 234);
        cash(eur, date(8, 6), AccountTransaction.Type.TAXES, 1500);
        cash(eur, date(8, 7), AccountTransaction.Type.TAX_REFUND, 600);
        cash(usd, date(8, 8), AccountTransaction.Type.FEES, 990);
        cash(usd, date(8, 11), AccountTransaction.Type.FEES_REFUND, 190);
        cash(eur, date(8, 15), AccountTransaction.Type.REMOVAL, 250000);
        trade(b, eur, PortfolioTransaction.Type.BUY, date(9, 1), unquoted, 7_00000000L, 65000, 450, "USD 0.9200");

        fixUuids(client);

        var charts = client.getSettings().getConfigurationSet("PerformanceChartView-PICKER");
        charts.add(chart("Sin referencias", series("Client-totals", true)));
        charts.add(chart("Referencias", series("Client-totals", true), series("[b]Security" + beta.getUUID(), false),
                        series("[b]Security00000000-0000-0000-0000-999999999999", true),
                        series("[b]Security" + index.getUUID(), true)));
        charts.add(chart("Otras", series("[b]Security" + alpha.getUUID(), true)));

        return client;
    }

    private static LocalDate date(int month, int day)
    {
        return LocalDate.of(2025, month, day);
    }

    private static boolean isWeekend(LocalDate date)
    {
        return date.getDayOfWeek() == DayOfWeek.SATURDAY || date.getDayOfWeek() == DayOfWeek.SUNDAY;
    }

    private static Security security(Client client, String name, String currency)
    {
        Security security = new Security(name, currency);
        client.addSecurity(security);
        return security;
    }

    private static void prices(Security security, LocalDate from, LocalDate to, long base, long step)
    {
        int index = 0;
        for (LocalDate date = from; !date.isAfter(to); date = date.plusDays(1))
            if (!isWeekend(date))
                security.addPrice(new SecurityPrice(date, base + (index++ * 7919L % 997) * step));
    }

    private static Account account(Client client, String name, String currency)
    {
        Account account = new Account(name);
        account.setCurrencyCode(currency);
        client.addAccount(account);
        return account;
    }

    private static Portfolio portfolio(Client client, String name, Account reference)
    {
        Portfolio portfolio = new Portfolio(name);
        portfolio.setReferenceAccount(reference);
        client.addPortfolio(portfolio);
        return portfolio;
    }

    private static AccountTransaction cash(Account account, LocalDate date, AccountTransaction.Type type, long amount)
    {
        AccountTransaction t = new AccountTransaction(date.atStartOfDay(), account.getCurrencyCode(), amount, null,
                        type);
        account.addTransaction(t);
        return t;
    }

    /** @param forex "CUR rate" when the security currency differs from the account currency */
    private static PortfolioTransaction trade(Portfolio portfolio, Account account, PortfolioTransaction.Type type,
                    LocalDate date, Security security, long shares, long amount, long fee, String forex)
    {
        BuySellEntry entry = new BuySellEntry(portfolio, account);
        entry.setType(type);
        entry.setDate(date.atTime(10, 30));
        entry.setSecurity(security);
        entry.setShares(shares);
        entry.setCurrencyCode(account.getCurrencyCode());
        entry.setAmount(amount);
        if (fee != 0)
            entry.getPortfolioTransaction().addUnit(new Transaction.Unit(Transaction.Unit.Type.FEE,
                            Money.of(account.getCurrencyCode(), fee)));
        if (forex != null)
        {
            String[] parts = forex.split(" ");
            BigDecimal rate = new BigDecimal(parts[1]);
            long gross = type == PortfolioTransaction.Type.BUY ? amount - fee : amount + fee;
            long foreign = BigDecimal.valueOf(gross).divide(rate, 0, RoundingMode.HALF_UP).longValue();
            entry.getPortfolioTransaction().addUnit(new Transaction.Unit(Transaction.Unit.Type.GROSS_VALUE,
                            Money.of(account.getCurrencyCode(), gross), Money.of(parts[0], foreign), rate));
        }
        entry.insert();
        return entry.getPortfolioTransaction();
    }

    private static void transfer(Account from, Account to, LocalDate date, long amount, long received)
    {
        AccountTransferEntry entry = new AccountTransferEntry(from, to);
        entry.setDate(date.atStartOfDay());
        entry.setCurrencyCode(from.getCurrencyCode());
        entry.setAmount(amount);
        entry.getSourceTransaction().addUnit(new Transaction.Unit(Transaction.Unit.Type.GROSS_VALUE,
                        Money.of(from.getCurrencyCode(), amount), Money.of(to.getCurrencyCode(), received),
                        BigDecimal.valueOf(amount).divide(BigDecimal.valueOf(received), 10, RoundingMode.HALF_DOWN)));
        entry.getTargetTransaction().setMonetaryAmount(Money.of(to.getCurrencyCode(), received));
        entry.insert();
    }

    private static void move(Portfolio from, Portfolio to, LocalDate date, Security security, long shares,
                    String currency, long amount)
    {
        PortfolioTransferEntry entry = new PortfolioTransferEntry(from, to);
        entry.setDate(date.atStartOfDay());
        entry.setSecurity(security);
        entry.setShares(shares);
        entry.setCurrencyCode(currency);
        entry.setAmount(amount);
        entry.insert();
    }

    private static void delivery(Portfolio portfolio, PortfolioTransaction.Type type, LocalDate date,
                    Security security, long shares, long amount)
    {
        portfolio.addTransaction(new PortfolioTransaction(date.atStartOfDay(), security.getCurrencyCode(), amount,
                        security, shares, type, 0, 0));
    }

    private static String series(String id, boolean visible)
    {
        return id + ";#0000FF;SOLID;false;2;" + visible + ";#0000FF";
    }

    private static ConfigurationSet.Configuration chart(String name, String... series) throws Exception
    {
        var constructor = ConfigurationSet.Configuration.class.getDeclaredConstructor(String.class);
        constructor.setAccessible(true);
        ConfigurationSet.Configuration chart = constructor.newInstance("chart-" + name);
        chart.setName(name);
        chart.setData(String.join(",", series));
        return chart;
    }

    private static void rates(Map<String, List<Object>> json, Map<String, ExchangeRateTimeSeries> series,
                    String currency, long base, long step, long range)
    {
        ExchangeRateTimeSeriesImpl rates = new ExchangeRateTimeSeriesImpl(new FixedExchangeRateProvider(), "EUR",
                        currency);
        List<Object> list = new ArrayList<>();
        int index = 0;
        // starts after the first transactions, so that some days only have a later rate
        for (LocalDate date = date(1, 20); !date.isAfter(date(12, 31)); date = date.plusDays(1))
        {
            if (isWeekend(date))
                continue;
            BigDecimal rate = BigDecimal.valueOf(base + index++ * step % range, 4);
            rates.addRate(new ExchangeRate(date, rate));
            Map<String, Object> entry = new LinkedHashMap<>();
            entry.put("day", date.toEpochDay());
            entry.put("rate", rate.toPlainString());
            list.add(entry);
        }
        json.put(currency, list);
        series.put(currency, rates);
    }

    /** The desktop's converter, fed with the given ECB series instead of the downloaded ones. */
    private static CurrencyConverter converter(Client client, Map<String, ExchangeRateTimeSeries> ecb, String term)
                    throws Exception
    {
        ExchangeRateProvider fixture = new ExchangeRateProvider()
        {
            @Override
            public String getName()
            {
                return "ECB";
            }

            @Override
            public List<ExchangeRateTimeSeries> getAvailableTimeSeries(Client ignored)
            {
                return List.copyOf(ecb.values());
            }
        };
        var constructor = ExchangeRateProviderFactory.class.getDeclaredConstructor(Client.class, List.class);
        constructor.setAccessible(true);
        // in the order the desktop registers its providers
        return new CurrencyConverterImpl(constructor.newInstance(client, List.of(fixture,
                        new FixedExchangeRateProvider(), new SecurityBasedExchangeRateProvider())), term);
    }

    private static Map<String, Object> expected(Client client, CurrencyConverter converter)
    {
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("holdings", List.of(holdings(client, converter, date(9, 20)),
                        holdings(client, converter, date(12, 24))));
        List<Security> benchmarks = client.getSecurities().stream()
                        .filter(s -> List.of("Índice", "Beta Inc", "Delta NV").contains(s.getName())).toList();
        result.put("intervals", List.of(interval(client, converter, date(1, 1), date(12, 31), benchmarks),
                        interval(client, converter, date(4, 1), date(10, 31), benchmarks),
                        interval(client, converter, date(6, 13), date(6, 20), benchmarks),
                        // "1A" (from the day before the first transaction) and "1M" seen on 2025-12-24
                        interval(client, converter, date(1, 7), date(12, 24), benchmarks),
                        interval(client, converter, date(11, 24), date(12, 24), benchmarks)));
        return result;
    }

    private static Map<String, Object> holdings(Client client, CurrencyConverter converter, LocalDate date)
    {
        ClientSnapshot snapshot = ClientSnapshot.create(client, converter, date);
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("day", date.toEpochDay());
        result.put("portfolios", snapshot.getPortfolios().stream().filter(p -> !p.getPositions().isEmpty())
                        .map(p -> portfolioHoldings(p, converter, date)).toList());
        result.put("accounts", snapshot.getAccounts().stream()
                        .filter(a -> a.getUnconvertedFunds().getAmount() != 0).map(a -> {
                            Map<String, Object> map = new LinkedHashMap<>();
                            map.put("uuid", a.getAccount().getUUID());
                            map.put("balance", a.getUnconvertedFunds().getAmount());
                            map.put("baseValue", a.getFunds().getAmount());
                            return map;
                        }).toList());
        result.put("total", snapshot.getMonetaryAssets().getAmount());
        // from before the first transaction
        result.put("securities", securities(client, converter, date(1, 1), date, (record, map) -> {
            map.put("shares", record.getSharesHeld());
            map.put("price", record.getQuoteInTermCurrency().getAmount());
            map.put("value", record.getMarketValue().getAmount());
            map.put("cost", record.getCost(CostMethod.FIFO, TaxesAndFees.INCLUDED).getAmount());
            map.put("costPerShare", record.getCostPerSharesHeld(CostMethod.FIFO, TaxesAndFees.INCLUDED).getAmount());
        }));
        return result;
    }

    private static Map<String, Object> portfolioHoldings(PortfolioSnapshot portfolio, CurrencyConverter converter,
                    LocalDate date)
    {
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("uuid", portfolio.getPortfolio().getUUID());
        // the desktop core returns positions in hash order
        result.put("positions", portfolio.getPositions().stream()
                        .sorted(Comparator.comparing((SecurityPosition p) -> p.getSecurity().getUUID())).map(p -> {
                            Map<String, Object> map = new LinkedHashMap<>();
                            map.put("uuid", p.getSecurity().getUUID());
                            map.put("shares", p.getShares());
                            map.put("price", p.getPrice().getValue());
                            map.put("priceDay", p.getPrice().getDate().toEpochDay());
                            map.put("value", p.calculateValue().getAmount());
                            map.put("baseValue", converter.convert(date, p.calculateValue()).getAmount());
                            return map;
                        }).toList());
        result.put("subtotal", portfolio.getValue().getAmount());
        return result;
    }

    private static Map<String, Object> interval(Client client, CurrencyConverter converter, LocalDate start,
                    LocalDate end, List<Security> benchmarks)
    {
        PerformanceIndex index = PerformanceIndex.forClient(client, converter, Interval.of(start, end),
                        new ArrayList<>());
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("start", start.toEpochDay());
        result.put("end", end.toEpochDay());
        result.put("days", Arrays.stream(index.getDates()).map(LocalDate::toEpochDay).toList());
        result.put("totals", index.getTotals());
        result.put("accumulated", index.getAccumulatedPercentage());
        result.put("cash", index.calculateDelta());
        Map<String, Object> series = new LinkedHashMap<>();
        for (Security security : benchmarks)
        {
            PerformanceIndex benchmark = PerformanceIndex.forSecurity(index, security);
            Map<String, Object> map = new LinkedHashMap<>();
            map.put("days", Arrays.stream(benchmark.getDates()).map(LocalDate::toEpochDay).toList());
            map.put("accumulated", benchmark.getAccumulatedPercentage());
            series.put(security.getUUID(), map);
        }
        result.put("benchmarks", series);
        result.put("securities", securities(client, converter, start, end, (record, map) -> {
            map.put("accumulated", record.getTrueTimeWeightedRateOfReturn());
            map.put("gain", record.getDelta().getAmount());
        }));
        return result;
    }

    /** What the desktop says of each security, by uuid and then by currency: the one of the file and its own. */
    private static Map<String, Object> securities(Client client, CurrencyConverter converter, LocalDate start,
                    LocalDate end, BiConsumer<LazySecurityPerformanceRecord, Map<String, Object>> describe)
    {
        Map<String, Map<String, Object>> result = new TreeMap<>();
        for (Security security : client.getSecurities())
        {
            if (security.getTransactions(client).isEmpty())
                continue;
            for (String currency : List.of(client.getBaseCurrency(), security.getCurrencyCode()))
                LazySecurityPerformanceSnapshot.create(client, converter.with(currency), Interval.of(start, end))
                                .getRecords().stream().filter(r -> r.getSecurity() == security).forEach(record -> {
                                    Map<String, Object> map = new LinkedHashMap<>();
                                    describe.accept(record, map);
                                    result.computeIfAbsent(security.getUUID(), u -> new LinkedHashMap<>())
                                                    .put(currency, map);
                                });
        }
        return new LinkedHashMap<>(result);
    }

    private static void save(Client client, File file, SaveFlag format, SaveFlag keyLength) throws Exception
    {
        ClientFactory.saveAs(client, file, PASSWORD.toCharArray(), EnumSet.of(format, SaveFlag.ENCRYPTED, keyLength));
    }

    private static void savePlain(Client client, File file, SaveFlag format) throws Exception
    {
        ClientFactory.saveAs(client, file, null, EnumSet.of(format, SaveFlag.COMPRESSED));
    }

    private static String dump(File file, String password) throws Exception
    {
        Client client = ClientFactory.load(file, password.toCharArray(), new NullProgressMonitor());

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("securities", client.getSecurities().stream()
                        .map(s -> named(s.getUUID(), s.getName(), s.getCurrencyCode())).toList());
        result.put("accounts", client.getAccounts().stream().map(a -> {
            Map<String, Object> account = named(a.getUUID(), a.getName(), a.getCurrencyCode());
            account.put("transactions", a.getTransactions().stream()
                            .map(t -> transaction(t, t.getType().name(), t.getCrossEntry())).toList());
            return account;
        }).toList());
        result.put("portfolios", client.getPortfolios().stream().map(p -> {
            Account reference = p.getReferenceAccount();
            Map<String, Object> portfolio = named(p.getUUID(), p.getName(),
                            reference == null ? null : reference.getCurrencyCode());
            portfolio.put("transactions", p.getTransactions().stream()
                            .map(t -> transaction(t, t.getType().name(), t.getCrossEntry())).toList());
            return portfolio;
        }).toList());

        return new GsonBuilder().setPrettyPrinting().create().toJson(result);
    }

    private static Map<String, Object> named(String uuid, String name, String currency)
    {
        Map<String, Object> map = new LinkedHashMap<>();
        map.put("uuid", uuid);
        map.put("name", name);
        map.put("currency", currency);
        return map;
    }

    private static Map<String, Object> transaction(Transaction t, String type, CrossEntry cross)
    {
        Map<String, Object> map = new LinkedHashMap<>();
        map.put("uuid", t.getUUID());
        map.put("type", type);
        map.put("date", t.getDateTime().toString());
        map.put("currency", t.getCurrencyCode());
        map.put("amount", t.getAmount());
        map.put("shares", t.getShares());
        map.put("security", t.getSecurity() == null ? null : t.getSecurity().getUUID());
        List<Map<String, Object>> units = t.getUnits().map(unit -> {
            Map<String, Object> u = new LinkedHashMap<>();
            u.put("type", unit.getType().name());
            u.put("amount", unit.getAmount().getAmount());
            u.put("currency", unit.getAmount().getCurrencyCode());
            if (unit.getForex() != null)
            {
                u.put("forexAmount", unit.getForex().getAmount());
                u.put("forexCurrency", unit.getForex().getCurrencyCode());
                u.put("rate", unit.getExchangeRate());
            }
            return u;
        }).toList();
        map.put("units", units);
        if (cross != null)
        {
            map.put("crossUuid", cross.getCrossTransaction(t).getUUID());
            map.put("crossOwner", ((TransactionOwner<?>) cross.getCrossOwner(t)).getUUID());
        }
        return map;
    }
}
