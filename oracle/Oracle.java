import com.google.gson.GsonBuilder;
import java.io.File;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.EnumSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import name.abuchen.portfolio.model.*;
import name.abuchen.portfolio.money.Money;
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
        Files.writeString(Path.of(directory.getPath(), "basic.json"),
                        dump(new File(directory, "basic-aes128.portfolio"), PASSWORD) + "\n");
    }

    private static Client basicClient()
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

        return client;
    }

    private static void save(Client client, File file, SaveFlag format, SaveFlag keyLength) throws Exception
    {
        ClientFactory.saveAs(client, file, PASSWORD.toCharArray(), EnumSet.of(format, SaveFlag.ENCRYPTED, keyLength));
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
